# Copyright (c) 2026, ISOFT LDA
# Author: Abbass Chokor
# For license information, please see license.txt

import frappe
from frappe import _
from frappe.utils import cint, flt, getdate

from isoft_warehouse_location_management.isoft_location_manager.api import (
	is_warehouse_enabled,
	natural_key,
	setting,
	sort_locations,
	sort_zones,
)
from isoft_warehouse_location_management.isoft_location_manager.doctype.warehouse_location.warehouse_location import (
	UNASSIGNED_CODE,
	warehouse_prefix,
)

# Opening this app is a Location Manager's job. Everyone else still sees and chooses
# locations on the documents they already work with — that needs no role at all.
# Three levels, not two. Shaping the warehouse — making locations and zones, deleting
# them, counting, importing — is a different job from moving stock between the shelves
# that already exist, and an operator does only the second.
MANAGE_ROLES = {"Location Manager", "System Manager"}
MOVE_ROLES = MANAGE_ROLES | {"Location Operator"}
PICKING_ROLES = MOVE_ROLES
TOL = 1e-9


# ======================================================================
# access helpers
# ======================================================================
def _roles():
	return set(frappe.get_roles(frappe.session.user))


def _require_access():
	from isoft_warehouse_location_management.isoft_location_manager.api import require_enabled

	require_enabled()
	if not (_roles() & PICKING_ROLES):
		frappe.throw(_("Not permitted."), frappe.PermissionError)


def _require_admin():
	if "System Manager" not in _roles():
		frappe.throw(_("Only System Manager can manage settings."), frappe.PermissionError)


def _require_manage():
	"""Shaping the warehouse: locations, zones, counts, imports."""
	if not (_roles() & MANAGE_ROLES):
		frappe.throw(_("Only a Location Manager can do this."), frappe.PermissionError)


def _require_preparer():
	"""Moving stock between locations — what an operator is here to do."""
	if not (_roles() & MOVE_ROLES):
		frappe.throw(_("You are not allowed to move stock here."), frappe.PermissionError)


# ======================================================================
# warehouse scope (User Permission + parent -> child rollup)
# ======================================================================
def _descendants(warehouse):
	"""All warehouses in the subtree rooted at `warehouse` (inclusive)."""
	node = frappe.db.get_value("Warehouse", warehouse, ["lft", "rgt"], as_dict=True)
	if not node or node.lft is None:
		return {warehouse}
	names = frappe.get_all(
		"Warehouse", filters={"lft": [">=", node.lft], "rgt": ["<=", node.rgt]}, pluck="name"
	)
	return set(names) | {warehouse}


def _user_perm_set():
	"""Warehouses this user may see per ERPNext User Permissions. None => no restriction."""
	if "System Manager" in _roles():
		return None
	perms = frappe.get_all(
		"User Permission",
		filters={"user": frappe.session.user, "allow": "Warehouse"},
		pluck="for_value",
	)
	if not perms:
		return None
	allowed = set()
	for wh in perms:
		allowed |= _descendants(wh)
	return allowed


def _allowed_set():
	"""Effective base = app-enabled warehouses ∩ user-permitted. None => all."""
	from isoft_warehouse_location_management.isoft_location_manager.api import enabled_warehouse_set

	enabled = enabled_warehouse_set()
	user = _user_perm_set()
	if enabled is None:
		return user
	if user is None:
		return enabled
	return enabled & user


def _scope(selected=None):
	"""Resolve the effective warehouse set for a selected node. None => all."""
	allowed = _allowed_set()
	sel = _descendants(selected) if selected else None
	if allowed is None:
		return sel  # None (all) or the selected subtree
	if sel is None:
		return allowed
	return allowed & sel


def _wh_cond(scope, col="warehouse"):
	"""Build a SQL fragment + params restricting `col` to `scope`.

	`col` may carry a table alias — `ss.warehouse`. Each part is quoted separately,
	because backticking the whole thing makes MariaDB read it as one column name.
	"""
	quoted = ".".join("`{0}`".format(part) for part in col.split("."))
	if scope is None:
		return "", []
	if not scope:
		return " and {0} in (%s)".format(quoted), ["__none__"]
	placeholders = ",".join(["%s"] * len(scope))
	return " and {0} in ({1})".format(quoted, placeholders), list(scope)


# ======================================================================
# bootstrap
# ======================================================================
@frappe.whitelist()
def can_access_picking():
	"""Safe to call with the module off — the navbar icon asks this before showing."""
	from isoft_warehouse_location_management.isoft_location_manager.api import is_enabled

	return bool(is_enabled() and (_roles() & PICKING_ROLES))


@frappe.whitelist()
def get_context():
	_require_access()
	roles = _roles()
	return {
		"theme_color": frappe.db.get_single_value("Picking Settings", "theme_color") or "Blue",
		"is_preparer": bool(MOVE_ROLES & roles),
		"can_manage": bool(MANAGE_ROLES & roles),
		"is_admin": "System Manager" in roles,
		"user": frappe.session.user,
		"warehouses": get_warehouses(),
	}


@frappe.whitelist()
def get_enabled_warehouses():
	"""Enabled warehouse names for Isoft Location Manager (empty list = all enabled)."""
	_require_access()
	from isoft_warehouse_location_management.isoft_location_manager.api import enabled_warehouse_set

	s = enabled_warehouse_set()
	return sorted(s) if s is not None else []


@frappe.whitelist()
def get_warehouses():
	"""Allowed warehouses, ordered as a tree (by lft), for scope selectors."""
	_require_access()
	allowed = _allowed_set()
	whs = frappe.get_all(
		"Warehouse",
		fields=["name", "warehouse_name", "is_group", "parent_warehouse", "lft", "rgt"],
		order_by="lft asc",
	)
	if allowed is not None:
		whs = [w for w in whs if w.name in allowed]
	return whs


# ======================================================================
# dashboard
# ======================================================================
@frappe.whitelist()
def get_dashboard_stats(warehouse=None):
	"""What a location manager needs to know at a glance.

	Not "how many documents are open" — that is ERPNext's job. This is about whether
	the warehouse is actually put away, whether the ledger can still be trusted, and
	which locations are doing the work.
	"""
	_require_access()
	scope = _scope(warehouse)
	cond, vals = _wh_cond(scope, "b.warehouse")
	lcond, lvals = _wh_cond(scope, "warehouse")

	# --- put-away coverage, in items and in units -------------------------------
	rows = frappe.db.sql(
		"""
		select b.item_code,
			sum(b.actual_qty) as on_hand,
			ifnull(sum(ls.assigned), 0) as shelved
		from `tabBin` b
		left join (
			select warehouse, item_code, sum(qty) as assigned
			from `tabLocation Stock` group by warehouse, item_code
		) ls on ls.warehouse = b.warehouse and ls.item_code = b.item_code
		where b.actual_qty > 0 {cond}
		group by b.item_code
		""".format(cond=cond),
		vals,
		as_dict=True,
	)
	shelved_items = partial_items = loose_items = 0
	units_shelved = units_loose = 0.0
	for r in rows:
		on_hand, shelved = flt(r.on_hand), flt(r.shelved)
		units_shelved += min(shelved, on_hand)
		units_loose += max(on_hand - shelved, 0)
		if shelved <= TOL:
			loose_items += 1
		elif shelved + TOL < on_hand:
			partial_items += 1
		else:
			shelved_items += 1

	# --- the locations themselves ----------------------------------------------
	locs = frappe.get_all(
		"Warehouse Location",
		filters={"is_active": 1, "is_unassigned": 0},
		fields=["name", "warehouse", "location_code", "location_name"],
		limit_page_length=0,
	)
	if scope is not None:
		locs = [l for l in locs if l.warehouse in scope]

	held = {}
	for r in frappe.db.sql(
		"select location, sum(qty) q, count(distinct item_code) n from `tabLocation Stock` "
		"where qty > 0 group by location", as_dict=True
	):
		held[r.location] = {"qty": flt(r.q), "items": cint(r.n)}

	busiest, empty = [], 0
	for l in locs:
		h = held.get(l.name) or {"qty": 0.0, "items": 0}
		if h["qty"] <= TOL:
			empty += 1
		busiest.append(
			{
				"location": l.name,
				"label": l.location_code or l.name,
				"warehouse": l.warehouse,
				"qty": h["qty"],
				"items": h["items"],
			}
		)
	busiest.sort(key=lambda x: -x["qty"])

	# --- movement, last 7 days --------------------------------------------------
	mcond, mvals = _wh_cond(scope, "m.warehouse")
	recent = frappe.db.sql(
		"""
		select m.entry_type, count(*) as n
		from `tabLocation Stock Movement` m
		where m.docstatus = 1 and m.posting_date >= date_sub(curdate(), interval 7 day) {cond}
		group by m.entry_type
		""".format(cond=mcond),
		mvals,
		as_dict=True,
	)
	moves = {r.entry_type: cint(r.n) for r in recent}

	active = frappe.db.sql(
		"""
		select coalesce(i.source_location, i.target_location) as location, count(*) as n
		from `tabLocation Stock Movement Item` i
		inner join `tabLocation Stock Movement` m on m.name = i.parent
		where m.docstatus = 1 and m.posting_date >= date_sub(curdate(), interval 7 day) {cond}
		group by location order by n desc limit 5
		""".format(cond=mcond),
		mvals,
		as_dict=True,
	)

	# --- items with stock but nowhere declared to keep them ----------------------
	homeless = 0
	if rows:
		dcond, dvals = _wh_cond(scope, "warehouse")
		declared = {
			d[0]
			for d in frappe.db.sql(
				"select distinct parent from `tabItem Default Location` "
				"where parenttype = 'Item' {0}".format(dcond),
				dvals,
			)
		}
		homeless = len([r for r in rows if r.item_code not in declared])

	total_units = units_shelved + units_loose
	return {
		"items_total": len(rows),
		"items_shelved": shelved_items,
		"items_partial": partial_items,
		"items_loose": loose_items,
		"units_shelved": units_shelved,
		"units_loose": units_loose,
		"coverage": (units_shelved / total_units * 100) if total_units else 0,
		"locations": len(locs),
		"locations_empty": empty,
		"busiest": busiest[:5],
		"moves_7d": sum(moves.values()),
		"moves_by_type": moves,
		"active_locations": [
			{"location": a.location, "moves": cint(a.n)} for a in active if a.location
		],
		"homeless_items": homeless,
	}


def _count_locations(scope):
	"""Real locations only — the per-warehouse Unassigned Stock location is plumbing."""
	rows = frappe.get_all(
		"Warehouse Location",
		filters={"is_active": 1, "is_unassigned": 0},
		fields=["name", "warehouse"],
	)
	if scope is not None:
		rows = [r for r in rows if r.warehouse in scope]
	return len(rows)


def _scope_label(warehouse, scope):
	"""What the dock says it is showing.

	"all warehouses" is only true for someone who may see them all. A user permitted one
	warehouse was being told the loose stock of every warehouse was in front of them,
	when it was only ever their own.
	"""
	if warehouse:
		return warehouse
	if scope is None:
		return _("all warehouses")
	if len(scope) == 1:
		return list(scope)[0]
	# narrowed by the enabled list, by User Permissions, or by both — the count is the
	# one thing that is true either way
	return _("{0} warehouses").format(len(scope))


@frappe.whitelist()
def get_unassigned(warehouse=None, search=None, start=0, limit=60, counts_only=0):
	"""Everything in the warehouse that has not been put away on a shelf yet.

	Derived from `Bin.actual_qty` minus what the real locations hold, so it needs no
	seeding and can never drift. Paged, because a single shop can easily have several
	hundred items still loose.

	`counts_only` skips the rows entirely. The dock's bar shows a count and a total
	whether or not anyone opens it, and fetching forty rows with their names to render
	one number is most of what made it feel slow.
	"""
	_require_access()
	scope = _scope(warehouse)
	# `warehouse` alone would be ambiguous between the bin and the balances subquery
	cond, params = _wh_cond(scope, "b.warehouse")
	start, limit = cint(start), cint(limit) or 60

	like_clause, like_params = "", []
	if search:
		like = "%{0}%".format(search.strip())
		parts = ["b.item_code like %s", "i.item_name like %s"]
		like_params = [like, like]
		scanned = _items_by_barcode(search)
		if scanned:
			# the dock is where loose stock is picked up from, and it is scanned there too
			parts.append("b.item_code in %s")
			like_params.append(tuple(scanned))
		like_clause = " and ({0})".format(" or ".join(parts))

	body = """
		from `tabBin` b
		{item_join}
		left join (
			select warehouse, item_code, sum(qty) as assigned
			from `tabLocation Stock` group by warehouse, item_code
		) ss on ss.warehouse = b.warehouse and ss.item_code = b.item_code
		where b.actual_qty - ifnull(ss.assigned, 0) > 0.000001 {cond} {like}
	""".format(
		cond=cond,
		like=like_clause,
		# joining Item is only worth it when its columns are actually selected
		item_join="inner join `tabItem` i on i.name = b.item_code"
		if (search or not cint(counts_only)) else "",
	)

	totals = frappe.db.sql(
		"""select count(*) as items, sum(b.actual_qty - ifnull(ss.assigned, 0)) as qty
		{body}""".format(body=body),
		params + like_params,
		as_dict=True,
	)
	total = totals[0] if totals else {}

	if cint(counts_only):
		return {
			"items": [],
			"start": 0,
			"has_more": cint(total.get("items")) > 0,
			"total_items": cint(total.get("items")),
			"total_qty": flt(total.get("qty")),
			"scope_label": _scope_label(warehouse, scope),
			"counts_only": 1,
		}

	rows = frappe.db.sql(
		"""select b.warehouse, b.item_code, i.item_name, i.stock_uom,
			b.actual_qty - ifnull(ss.assigned, 0) as qty
		{body}
		order by qty desc, b.item_code asc
		limit {limit} offset {start}""".format(body=body, limit=limit + 1, start=start),
		params + like_params,
		as_dict=True,
	)
	has_more = len(rows) > limit
	rows = rows[:limit]

	barcodes = _barcodes_for([r["item_code"] for r in rows])
	for r in rows:
		r["barcode"] = barcodes.get(r["item_code"])

	return {
		"items": rows,
		"start": start,
		"has_more": has_more,
		"total_items": cint(total.get("items")),
		"total_qty": flt(total.get("qty")),
		"scope_label": _scope_label(warehouse, scope),
	}


# ======================================================================
# direct location management
# ======================================================================
# Moving stock between two locations of the same warehouse changes nothing about the
# warehouse's real stock — it is a re-shelving, not a transaction. So it needs no Stock
# Entry and no accounting: a Location Stock Movement records it and that is all.
@frappe.whitelist()
def move_between_locations(warehouse, item_code, from_location, to_location, qty):
	"""Move an item from one shelf to another. Either end may be unassigned stock."""
	_require_preparer()
	qty = flt(qty)
	if qty <= 0:
		frappe.throw(_("Enter a quantity greater than zero."))
	if from_location == to_location:
		frappe.throw(_("Pick a different location to move to."))

	unassigned = frappe.db.get_value(
		"Warehouse Location", {"warehouse": warehouse, "is_unassigned": 1}, "name"
	)
	from_location = from_location or unassigned
	to_location = to_location or unassigned

	entry_type = "Transfer"
	if from_location == unassigned:
		entry_type = "Stock In"
	elif to_location == unassigned:
		entry_type = "Stock Out"

	doc = frappe.get_doc(
		{
			"doctype": "Location Stock Movement",
			"entry_type": entry_type,
			"warehouse": warehouse,
			"posting_date": frappe.utils.nowdate(),
			"remarks": _("Moved on the warehouse board"),
			"items": [
				{
					"item_code": item_code,
					"qty": qty,
					"source_location": from_location,
					"target_location": to_location,
				}
			],
		}
	)
	doc.flags.ignore_permissions = True
	doc.insert(ignore_permissions=True)
	doc.submit()
	return {"movement": doc.name, "entry_type": entry_type}


@frappe.whitelist()
def set_location_qty(warehouse, item_code, location, qty):
	"""Set what a shelf holds. The difference comes from, or goes to, unassigned stock.

	Lowering a shelf does not destroy stock — it just stops claiming it, and the
	remainder shows up as unassigned again. Raising it takes from the unassigned pool,
	which is what stops a shelf from claiming more than the warehouse has.
	"""
	_require_preparer()
	from isoft_warehouse_location_management.isoft_location_manager.doctype.location_stock.location_stock import (
		get_balance,
		unassigned_qty,
	)

	if frappe.db.get_value("Warehouse Location", location, "is_unassigned"):
		frappe.throw(
			_("Unassigned stock is whatever is left over — put items on a shelf to change it.")
		)

	target = flt(qty)
	if target < 0:
		frappe.throw(_("A location cannot hold less than nothing."))

	current = get_balance(location, item_code)
	delta = target - current
	if abs(delta) <= TOL:
		return {"changed": 0, "qty": current}

	if delta > 0:
		loose = unassigned_qty(warehouse, item_code)
		if delta > loose + TOL:
			frappe.throw(
				_(
					"Only {0} of {1} is unassigned in {2}. Take the rest off another location first."
				).format(flt(loose), item_code, warehouse),
				title=_("Not Enough Unassigned"),
			)

	result = move_between_locations(
		warehouse,
		item_code,
		from_location=None if delta > 0 else location,
		to_location=location if delta > 0 else None,
		qty=abs(delta),
	)
	result.update({"changed": delta, "qty": target})
	return result


# ======================================================================
# location ledger
# ======================================================================
@frappe.whitelist()
def get_ledger(warehouse=None, location=None, item_code=None, start=0, limit=50,
		from_date=None, to_date=None, after=None):
	"""Every movement that touched a location, newest first, one page at a time.

	One document line becomes one ledger line per end it names, so a transfer reads as
	an out on the shelf it left and an in on the shelf it reached. That is what makes
	the ledger readable per location rather than per document.

	Pages continue from `after` — the position of the last line already shown — rather
	than from an offset, so the hundredth page costs what the first does. `start` is
	still honoured when no position is given.
	"""
	# The movement records are kept to be audited, not worked from, so reading them is a
	# System Manager's business — the same rule the doctype itself now carries. Leaving
	# these open would have let through the API exactly what the doctype refuses.
	_require_admin()
	scope = _scope(warehouse)
	cond, params = _wh_cond(scope, "m.warehouse")
	start = cint(start)
	limit = min(max(cint(limit) or 50, 1), 200)

	extra, extra_params = "", []
	if from_date and to_date and getdate(from_date) > getdate(to_date):
		from_date, to_date = to_date, from_date
	if from_date:
		extra += " and m.posting_date >= %s"
		extra_params.append(getdate(from_date))
	if to_date:
		extra += " and m.posting_date <= %s"
		extra_params.append(getdate(to_date))
	if location:
		extra += " and (i.source_location = %s or i.target_location = %s)"
		extra_params += [location, location]
	if item_code:
		extra += " and i.item_code = %s"
		extra_params.append(item_code)

	cursor = frappe.parse_json(after) if after else None
	if cursor:
		# strictly after the last line shown, in the same order the query sorts by
		extra += (
			" and (m.posting_date < %s or (m.posting_date = %s and (m.creation < %s"
			" or (m.creation = %s and (m.name < %s or (m.name = %s and i.idx > %s))))))"
		)
		extra_params += [cursor.get("d"), cursor.get("d"), cursor.get("c"), cursor.get("c"),
			cursor.get("n"), cursor.get("n"), cint(cursor.get("x"))]
		start = 0

	rows = frappe.db.sql(
		"""
		select m.name, m.entry_type, m.warehouse, m.posting_date, m.posting_time,
			m.remarks, m.reference_stock_entry, m.reference_sales_document,
			m.reference_doctype, m.owner, m.creation,
			i.idx, i.item_code, i.item_name, i.qty, i.source_location, i.target_location
		from `tabLocation Stock Movement Item` i
		inner join `tabLocation Stock Movement` m on m.name = i.parent
		where m.docstatus = 1 {cond} {extra}
		order by m.posting_date desc, m.creation desc, m.name desc, i.idx asc
		limit {limit} offset {start}
		""".format(cond=cond, extra=extra, limit=limit + 1, start=start),
		params + extra_params,
		as_dict=True,
	)
	has_more = len(rows) > limit
	rows = rows[:limit]

	unassigned = _unassigned_names()
	out = []
	for r in rows:
		out.append(
			{
				"movement": r.name,
				"entry_type": r.entry_type,
				"warehouse": r.warehouse,
				"posting_date": str(r.posting_date or ""),
				# hours and minutes; a time before 10:00 has no leading zero, so it is not cut by length
				"posting_time": ":".join(str(r.posting_time or "").split(":")[:2]),
				"item_code": r.item_code,
				"item_name": r.item_name,
				"qty": flt(r.qty),
				"source": r.source_location,
				"target": r.target_location,
				"source_loose": 1 if r.source_location in unassigned else 0,
				"target_loose": 1 if r.target_location in unassigned else 0,
				"reference": _ledger_reference(r),
				"user": r.owner,
				"remarks": r.remarks,
				# when one location is in focus, say whether this line added or removed
				"direction": (
					"in" if location and r.target_location == location
					else ("out" if location and r.source_location == location else None)
				),
			}
		)
	last = rows[-1] if rows else None
	next_cursor = (
		{"d": str(last.posting_date), "c": str(last.creation), "n": last.name, "x": cint(last.idx)}
		if has_more and last else None
	)
	return {"rows": out, "start": start, "has_more": has_more, "next": next_cursor}


@frappe.whitelist()
def search_ledger_locations(txt="", warehouse=None, limit=20):
	"""Locations matching what was typed, within the current scope, a few at a time.

	The ledger's location filter used to list every location up front; it asks for
	a short page of matches instead.
	"""
	# The movement records are kept to be audited, not worked from, so reading them is a
	# System Manager's business — the same rule the doctype itself now carries. Leaving
	# these open would have let through the API exactly what the doctype refuses.
	_require_admin()
	scope = _scope(warehouse)
	cond, params = _wh_cond(scope, "warehouse")
	limit = min(max(cint(limit) or 20, 1), 50)
	txt = (txt or "").strip()
	like = ""
	if txt:
		like = " and (name like %s or location_code like %s or location_name like %s or warehouse like %s)"
		params = params + ["%" + txt + "%"] * 4
	rows = frappe.db.sql(
		"""
		select name, location_code, location_name, warehouse, is_unassigned
		from `tabWarehouse Location`
		where is_active = 1 {cond} {like}
		order by is_unassigned asc, location_code asc
		limit {limit}
		""".format(cond=cond, like=like, limit=limit),
		params,
		as_dict=True,
	)
	out = []
	for r in rows:
		if r.is_unassigned:
			label = _("Unassigned Stock") + " — " + (r.warehouse or "")
		else:
			label = r.location_code or r.name
			if r.location_name and r.location_name != r.location_code:
				label += " · " + r.location_name
			label += " (" + (r.warehouse or "") + ")"
		out.append({"name": r.name, "label": label})
	return out


def _unassigned_names():
	return set(frappe.get_all("Warehouse Location", filters={"is_unassigned": 1}, pluck="name"))


def _ledger_reference(row):
	"""What caused the movement, named as the document that caused it."""
	if row.reference_stock_entry:
		return {"doctype": "Stock Entry", "name": row.reference_stock_entry}
	if row.reference_sales_document:
		return {"doctype": row.reference_doctype or "Sales Invoice", "name": row.reference_sales_document}
	return None


@frappe.whitelist()
def get_ledger_locations(warehouse=None):
	"""Locations available to filter the ledger by, within the current scope."""
	# The movement records are kept to be audited, not worked from, so reading them is a
	# System Manager's business — the same rule the doctype itself now carries. Leaving
	# these open would have let through the API exactly what the doctype refuses.
	_require_admin()
	scope = _scope(warehouse)
	rows = frappe.get_all(
		"Warehouse Location",
		filters={"is_active": 1},
		fields=["name", "location_code", "location_name", "warehouse", "is_unassigned"],
		order_by="warehouse asc, is_unassigned asc, pick_priority asc, location_code asc",
	)
	if scope is not None:
		rows = [r for r in rows if r.warehouse in scope]
	return sort_locations(rows)


# ======================================================================
# what one location holds
# ======================================================================
@frappe.whitelist()
def get_location_contents(location):
	"""Everything on one shelf, for the editor behind its Edit button."""
	_require_access()
	from isoft_warehouse_location_management.isoft_location_manager.doctype.location_stock.location_stock import (
		unassigned_qty,
	)

	loc = frappe.db.get_value(
		"Warehouse Location",
		location,
		["name", "location_code", "location_name", "warehouse", "description",
		 "is_active", "is_unassigned", "location_type", "zone"],
		as_dict=True,
	)
	if not loc:
		frappe.throw(_("Location {0} does not exist.").format(location))

	if loc.is_unassigned:
		# the loose pool is derived; the dock is where it is managed
		return {"location": loc, "items": [], "total_qty": 0, "is_unassigned": 1}

	rows = frappe.get_all(
		"Location Stock",
		filters={"location": location},
		fields=["item_code", "item_name", "qty"],
		order_by="qty desc, item_code asc",
		limit_page_length=0,
	)
	codes = [r.item_code for r in rows]
	defaults = _item_defaults(loc.warehouse, codes)
	# one query each for the units and the barcodes, not one per line: this is the screen
	# people open on the shelf that holds the most
	uoms = {
		i.name: i.stock_uom
		for i in frappe.get_all(
			"Item", filters={"name": ["in", codes]}, fields=["name", "stock_uom"],
			limit_page_length=0,
		)
	} if codes else {}
	barcodes = _barcodes_for(codes)
	items = []
	for r in rows:
		held = flt(r.qty)
		mine = defaults.get(r.item_code) or {}
		items.append(
			{
				"item_code": r.item_code,
				"item_name": r.item_name,
				"qty": held,
				"uom": uoms.get(r.item_code),
				"barcode": barcodes.get(r.item_code),
				# how much more this shelf could take without breaking the partition
				"loose": unassigned_qty(loc.warehouse, r.item_code),
				# where this item says it is picked from. There is no put-away equivalent:
				# putting away is decided at the shelf, not declared in advance.
				"default_out": 1 if mine.get("out") == location else 0,
				"out_elsewhere": mine.get("out") if mine.get("out") and mine.get("out") != location else None,
			}
		)

	return {
		"location": loc,
		"items": items,
		"total_qty": sum(i["qty"] for i in items),
		"is_unassigned": 0,
	}


def _item_defaults(warehouse, item_codes):
	"""{item_code: {"out": location}} for one warehouse."""
	out = {}
	if not item_codes:
		return out
	for r in frappe.get_all(
		"Item Default Location",
		filters={"parent": ["in", list(set(item_codes))], "parenttype": "Item", "warehouse": warehouse},
		fields=["parent", "location", "default_out"],
		limit_page_length=0,
	):
		if r.default_out:
			out.setdefault(r.parent, {})["out"] = r.location
	return out


@frappe.whitelist()
def set_item_default_location(item_code, warehouse, location, direction="out", on=1):
	"""Say where an item is picked from in this warehouse.

	Only picking has a declared location. Where something is *put away* is a decision
	made at the shelf, by whoever is holding it — so it is chosen on the document each
	time rather than set in advance.

	One location holds the role per warehouse, so setting it here clears it wherever it
	was before.
	"""
	_require_manage()
	if direction != "out":
		frappe.throw(_("Only a pick location can be declared."))
	field = "default_out"
	on = cint(on)

	if frappe.db.get_value("Warehouse Location", location, "is_unassigned"):
		frappe.throw(_("Unassigned stock is where things are before they have a home."))

	item = frappe.get_doc("Item", item_code)
	rows = [r for r in (item.get("custom_default_locations") or []) if r.warehouse == warehouse]

	# the role belongs to one location at a time
	for r in rows:
		if r.location != location:
			r.set(field, 0)

	mine = next((r for r in rows if r.location == location), None)
	if on:
		if not mine:
			mine = item.append("custom_default_locations", {"warehouse": warehouse, "location": location})
			mine.set("default_out", 0)
		mine.set(field, 1)
	elif mine:
		mine.set(field, 0)

	# a row that claims nothing is just noise
	item.set(
		"custom_default_locations",
		[r for r in (item.get("custom_default_locations") or []) if cint(r.default_out)],
	)
	item.flags.ignore_permissions = True
	item.flags.ignore_mandatory = True
	item.save(ignore_permissions=True)

	from isoft_warehouse_location_management.isoft_location_manager.api import log_activity

	log_activity(
		"Location", "Default {0}".format("put-away" if direction == "in" else "pick"),
		location, warehouse=warehouse, reference_type="Warehouse Location",
		message=_("{0} · {1}").format(item_code, _("set") if on else _("cleared")),
	)
	return _item_defaults(warehouse, [item_code]).get(item_code) or {}


@frappe.whitelist()
def apply_location_contents(location, rows):
	"""Set what a shelf holds, item by item, in one round trip.

	Every change goes through the same re-shelving the board uses: lowering a line
	returns the difference to unassigned stock, raising it takes from there. Nothing
	here can invent or destroy stock — it only moves it inside the warehouse.
	"""
	_require_manage()
	loc = frappe.db.get_value(
		"Warehouse Location", location, ["warehouse", "is_unassigned"], as_dict=True
	)
	if not loc:
		frappe.throw(_("Location {0} does not exist.").format(location))
	if loc.is_unassigned:
		frappe.throw(_("Unassigned stock is whatever is left over — it cannot be edited directly."))

	applied, problems = [], []
	for row in frappe.parse_json(rows) or []:
		item_code = row.get("item_code")
		if not item_code:
			continue
		try:
			result = set_location_qty(loc.warehouse, item_code, location, flt(row.get("qty")))
			if result.get("changed"):
				applied.append({"item_code": item_code, "changed": flt(result["changed"])})
		except frappe.ValidationError as e:
			problems.append({"item_code": item_code, "message": str(e)})

	return {"applied": applied, "problems": problems}


# ======================================================================
# reconciliation
# ======================================================================
@frappe.whitelist()
def get_drift(warehouse=None, limit=200):
	"""Items whose locations claim more than the warehouse actually holds.

	The partition should always balance. It stops balancing when stock leaves through
	a document the app does not mirror — so this is the number that says whether the
	ledger can still be trusted, per item.
	"""
	_require_access()
	scope = _scope(warehouse)
	cond, params = _wh_cond(scope, "ss.warehouse")
	rows = frappe.db.sql(
		"""
		select ss.warehouse, ss.item_code, i.item_name,
			sum(ss.qty) as assigned,
			ifnull(b.actual_qty, 0) as bin_qty,
			ifnull(b.actual_qty, 0) - sum(ss.qty) as unassigned
		from `tabLocation Stock` ss
		inner join `tabItem` i on i.name = ss.item_code
		left join `tabBin` b on b.item_code = ss.item_code and b.warehouse = ss.warehouse
		where 1 = 1 {cond}
		group by ss.warehouse, ss.item_code, i.item_name, b.actual_qty
		having sum(ss.qty) > ifnull(b.actual_qty, 0) + 0.000001
		order by (sum(ss.qty) - ifnull(b.actual_qty, 0)) desc
		limit {limit}
		""".format(cond=cond, limit=cint(limit) or 200),
		params,
		as_dict=True,
	)
	for r in rows:
		r["over_claimed"] = flt(r.assigned) - flt(r.bin_qty)
	return rows


@frappe.whitelist()
def clear_drift(warehouse, item_code):
	"""Write a location balance back down to what the warehouse really holds.

	Posts a real Stock Out movement so the correction is on the record rather than an
	invisible edit, taking it off the fullest locations first.
	"""
	_require_manage()
	rows = frappe.get_all(
		"Location Stock",
		filters={"warehouse": warehouse, "item_code": item_code, "qty": [">", 0]},
		fields=["location", "qty"],
		order_by="qty desc",
	)
	assigned = sum(flt(r.qty) for r in rows)
	bin_qty = flt(
		frappe.db.get_value("Bin", {"warehouse": warehouse, "item_code": item_code}, "actual_qty")
	)
	excess = assigned - bin_qty
	if excess <= TOL:
		return {"corrected": 0}

	items, left = [], excess
	for r in rows:
		if left <= TOL:
			break
		take = min(left, flt(r.qty))
		items.append({"item_code": item_code, "qty": take, "source_location": r.location})
		left -= take

	doc = frappe.get_doc(
		{
			"doctype": "Location Stock Movement",
			"entry_type": "Stock Out",
			"warehouse": warehouse,
			"posting_date": frappe.utils.nowdate(),
			"remarks": _(
				"Correction: locations claimed {0} but the warehouse holds {1}."
			).format(assigned, bin_qty),
			"items": items,
		}
	)
	doc.flags.ignore_permissions = True
	doc.flags.picking_validation_mode = "Warn"
	doc.insert(ignore_permissions=True)
	doc.submit()
	return {"corrected": excess, "movement": doc.name}


# ======================================================================
# warehouse explorer
# ======================================================================
def _barcodes_for(item_codes):
	"""One barcode per item: the first, which is the one on the label.

	Fetched for the whole screen in a single query — a card is not worth one of its own.
	"""
	codes = [c for c in set(item_codes or []) if c]
	if not codes:
		return {}
	found = {}
	# highest idx first, so the lowest — the primary barcode — is what remains
	for r in frappe.get_all(
		"Item Barcode", filters={"parent": ("in", codes)},
		fields=["parent", "barcode"], order_by="idx desc", limit_page_length=0,
	):
		found[r.parent] = r.barcode
	return found


def _items_by_barcode(search):
	"""Item codes whose barcode matches what was typed — or scanned.

	A scanner sends the whole barcode and presses Enter, so the exact match is the case
	that matters and is tried first. A partial one helps somebody keying in the first
	digits by hand, but only once there are enough of them to mean something: on a short
	fragment every barcode on the site would match, which is slower and says nothing.
	"""
	search = (search or "").strip()
	if not search:
		return set()
	exact = frappe.get_all("Item Barcode", filters={"barcode": search}, pluck="parent", limit_page_length=0)
	if exact or len(search) < 5:
		return set(exact)
	return set(
		frappe.get_all(
			"Item Barcode", filters={"barcode": ("like", "%{0}%".format(search))},
			pluck="parent", limit_page_length=200,
		)
	)


@frappe.whitelist()
def get_locations_with_items(warehouse=None, search=None):
	_require_access()
	scope = _scope(warehouse)
	search = (search or "").strip().lower()
	# a scan finds the item the barcode is stuck on, wherever it is put away
	scanned = _items_by_barcode(search)

	locations = frappe.get_all(
		"Warehouse Location",
		filters={"is_active": 1},
		fields=[
			"name", "location_code", "location_name", "warehouse", "description",
			"is_active", "is_unassigned", "location_type", "pick_priority", "zone",
		],
		order_by="warehouse asc, is_unassigned asc, pick_priority asc, location_code asc",
	)
	if scope is not None:
		locations = [s for s in locations if s.warehouse in scope]
	locations = sort_locations(locations)

	stock = frappe.get_all(
		"Location Stock",
		fields=["location", "item_code", "item_name", "qty", "warehouse"],
		limit_page_length=0,
	)
	if scope is not None:
		stock = [r for r in stock if r.warehouse in scope]
	# A line at zero says the item belongs on that shelf but is not there now. Useful to
	# some warehouses, clutter to others, so it is a setting rather than a rule.
	if not setting("show_empty_lines"):
		stock = [r for r in stock if abs(flt(r.qty)) > TOL]

	barcodes = _barcodes_for([r.item_code for r in stock])
	by_section = {}
	for r in stock:
		r.barcode = barcodes.get(r.item_code)
		by_section.setdefault(r.location, []).append(r)

	# zones are an organising layer over the same locations — one lookup, not one per card
	zone_meta = {
		z.name: z
		for z in frappe.get_all(
			"Warehouse Zone",
			fields=["name", "zone_code", "zone_name", "warehouse"],
			limit_page_length=0,
		)
	}

	result = []
	for s in locations:
		if s.is_unassigned:
			# shown in its own dock, which can page and search — a capped column could
			# never do justice to several hundred loose items
			continue
		items = by_section.get(s.name, [])
		if search:
			sec_match = search in (s.location_code or "").lower() or search in (s.location_name or "").lower()
			items = [
				i for i in items
				if search in (i.item_code or "").lower()
				or search in (i.item_name or "").lower()
				or i.item_code in scanned
			] if not sec_match else items
			if not sec_match and not items:
				continue
		items.sort(key=lambda i: (i.item_code or ""))
		result.append(
			{
				"location": s.name,
				"location_code": s.location_code,
				"location_name": s.location_name,
				"warehouse": s.warehouse,
				"description": s.description,
				"is_active": s.is_active,
				"is_unassigned": 0,
				"location_type": s.location_type,
				"zone": s.zone,
				"zone_code": (zone_meta.get(s.zone) or {}).get("zone_code"),
				"zone_name": (zone_meta.get(s.zone) or {}).get("zone_name"),
				"items": items,
				"item_count": len(items),
				"listed": len(items),
				"total_qty": sum(flt(i.qty) for i in items),
			}
		)
	return result


UNASSIGNED_PREVIEW = 60


def _unassigned_location_row(location, search=None):
	"""What is in the warehouse but not yet put away.

	Derived on the fly from `Bin.actual_qty` minus what the real locations hold, so it
	needs no seeding and can never drift. Only the largest holdings are listed — the
	count tells the operator how much more there is.
	"""
	like = "%{0}%".format(search) if search else None
	params = [location.warehouse]
	clause = ""
	if like:
		clause = " and (b.item_code like %s or i.item_name like %s)"
		params += [like, like]

	rows = frappe.db.sql(
		"""
		select b.item_code, i.item_name,
			b.actual_qty - ifnull(ss.assigned, 0) as qty
		from `tabBin` b
		inner join `tabItem` i on i.name = b.item_code
		left join (
			select warehouse, item_code, sum(qty) as assigned
			from `tabLocation Stock` group by warehouse, item_code
		) ss on ss.warehouse = b.warehouse and ss.item_code = b.item_code
		where b.warehouse = %s and b.actual_qty - ifnull(ss.assigned, 0) > 0.000001
		{0}
		order by qty desc
		""".format(clause),
		params,
		as_dict=True,
	)
	if search and not rows:
		sec_match = search in (location.location_code or "").lower() or search in (
			location.location_name or ""
		).lower()
		if not sec_match:
			return None

	preview = rows[:UNASSIGNED_PREVIEW]
	for r in preview:
		r["warehouse"] = location.warehouse
		r["location"] = location.name

	return {
		"location": location.name,
		"location_code": location.location_code,
		"location_name": location.location_name,
		"warehouse": location.warehouse,
		"description": location.description,
		"is_active": 1,
		"is_unassigned": 1,
		"items": preview,
		"item_count": len(rows),
		"listed": len(preview),
		"total_qty": sum(flt(r.qty) for r in rows),
	}


@frappe.whitelist()
def get_locations_for_warehouse(warehouse):
	"""Active locations belonging to a specific warehouse (for pickers)."""
	_require_access()
	return sort_locations(frappe.get_all(
		"Warehouse Location",
		filters={"is_active": 1, "warehouse": warehouse},
		fields=["name", "location_code", "location_name", "is_unassigned", "location_type", "pick_priority"],
		order_by="is_unassigned asc, pick_priority asc, location_code asc",
	))


@frappe.whitelist()
def get_pick_options(warehouse, items, qty_by_item=None):
	"""Where each item can be picked from, and which location should already be chosen.

	Thin wrapper over the shared resolver so the dashboard, the desk forms and the
	Stock Entry hook all answer the question the same way.
	Returns {item_code: {mode, location, candidates, split, reason}}.
	"""
	_require_access()
	from isoft_warehouse_location_management.isoft_location_manager.location_resolver import resolve

	return resolve(warehouse, items, "out", qty_by_item)


@frappe.whitelist()
def get_putaway_options(warehouse, items):
	"""Where each item should be put away. Same resolver, other direction."""
	_require_access()
	from isoft_warehouse_location_management.isoft_location_manager.location_resolver import resolve

	return resolve(warehouse, items, "in")


# ======================================================================
# manage locations + distribute stock (Location Stock Movement)
# ======================================================================
@frappe.whitelist()
def create_locations(warehouse, rows):
	"""Bulk-create locations in one warehouse. `rows` = JSON list of {location_code, description}.

	The location name is taken from the code (no separate name needed). Existing codes are skipped.
	"""
	_require_manage()
	if not warehouse:
		frappe.throw(_("Select a warehouse."))
	rows = frappe.parse_json(rows)
	created, skipped = [], []
	for r in rows:
		code = (r.get("location_code") or "").strip().upper()
		if not code:
			continue
		# codes are unique per warehouse now, so the same rack label may exist elsewhere
		if frappe.db.exists("Warehouse Location", {"warehouse": warehouse, "location_code": code}):
			skipped.append(code)
			continue
		if code == UNASSIGNED_CODE:
			skipped.append(code)
			continue
		doc = frappe.get_doc(
			{
				"doctype": "Warehouse Location",
				"location_code": code,
				"location_name": code,
				"warehouse": warehouse,
				"description": r.get("description") or None,
				"is_active": 1,
			}
		)
		doc.insert(ignore_permissions=True)
		created.append(doc.name)
	if created:
		from isoft_warehouse_location_management.isoft_location_manager.api import log_activity

		log_activity("Location", "Created", ", ".join(created[:8]) + ("…" if len(created) > 8 else ""),
			warehouse=warehouse, reference_type="Warehouse Location",
			message=_("{0} location(s): {1}").format(len(created), ", ".join(created)))
	return {"created": len(created), "names": created, "skipped": skipped}


# Every reference to a location is a Link, which `rename_doc` follows by itself — except
# the allocation on a document line, which is a JSON list of {location, qty} in a Text
# field. Left behind, it would go on naming a location that no longer exists and the
# sheet, the ledger and the document would stop agreeing.
ALLOCATION_TABLES = (
	("Stock Entry Detail", "custom_location_allocation"),
	("Delivery Note Item", "custom_location_allocation"),
	("Sales Invoice Item", "custom_location_allocation"),
)


def _rename_in_allocations(old, new):
	"""Point the allocations on document lines at a location's new name.

	The LIKE only narrows the rows to read; the match itself is made on the parsed
	value, because one code is often the beginning of another — renaming A-1 must not
	touch A-10.
	"""
	touched = 0
	for doctype, field in ALLOCATION_TABLES:
		if not frappe.db.has_column(doctype, field):
			continue
		rows = frappe.db.sql(
			"select name, `{0}` as alloc from `tab{1}` where `{0}` like %s".format(field, doctype),
			("%{0}%".format(old),),
			as_dict=True,
		)
		for r in rows:
			try:
				parts = frappe.parse_json(r.alloc)
			except Exception:
				continue
			if not isinstance(parts, list):
				continue
			hit = False
			for part in parts:
				if isinstance(part, dict) and part.get("location") == old:
					part["location"] = new
					hit = True
			if hit:
				frappe.db.set_value(doctype, r.name, field, frappe.as_json(parts), update_modified=False)
				touched += 1
	return touched


def _rename_location(doc, new_code):
	"""Give a location a different code.

	The code is part of the record's name — `01-A-01` — so changing it is a rename, not
	an edit. Doing it properly is worth it: a shelf that has been relabelled should not
	go on answering to the label painted over.
	"""
	new_code = (new_code or "").strip().upper()
	if not new_code or new_code == doc.location_code:
		return doc.name
	if doc.is_unassigned:
		frappe.throw(_("{0} is the system location of {1} and cannot be renamed.").format(
			doc.name, doc.warehouse))
	if new_code == UNASSIGNED_CODE:
		frappe.throw(_("{0} is reserved for unassigned stock.").format(UNASSIGNED_CODE))
	if frappe.db.exists("Warehouse Location", {
		"warehouse": doc.warehouse, "location_code": new_code, "name": ["!=", doc.name],
	}):
		frappe.throw(_("{0} already has a location called {1}.").format(doc.warehouse, new_code))

	old = doc.name
	prefix = doc.warehouse_prefix or warehouse_prefix(doc.warehouse)
	new = "{0}-{1}".format(prefix, new_code)
	if new != old:
		if frappe.db.exists("Warehouse Location", new):
			frappe.throw(_("{0} already has a location called {1}.").format(doc.warehouse, new_code))
		frappe.rename_doc("Warehouse Location", old, new, force=True, show_alert=False)
	frappe.db.set_value("Warehouse Location", new, "location_code", new_code, update_modified=False)
	_rename_in_allocations(old, new)

	from isoft_warehouse_location_management.isoft_location_manager.api import log_activity

	log_activity("Location", "Renamed", new, warehouse=doc.warehouse,
		reference_type="Warehouse Location", message=_("{0} is now {1}").format(old, new))
	return new


@frappe.whitelist()
def update_location(name, location_name=None, description=None, is_active=None, location_code=None):
	_require_manage()
	doc = frappe.get_doc("Warehouse Location", name)
	if location_code is not None:
		# the rename comes first: everything below is written onto the record it leaves
		name = _rename_location(doc, location_code)
		doc = frappe.get_doc("Warehouse Location", name)
	if location_name is not None:
		# A location always answers to something, and the field is mandatory: blank falls
		# back to its code, which is what creating one does.
		doc.location_name = (location_name or "").strip() or doc.location_code
	if description is not None:
		doc.description = description
	if is_active is not None:
		doc.is_active = cint(is_active)
	doc.flags.ignore_permissions = True
	doc.save(ignore_permissions=True)
	from isoft_warehouse_location_management.isoft_location_manager.api import log_activity

	log_activity("Location", "Updated", doc.name, warehouse=doc.warehouse, reference_type="Warehouse Location",
		message=_("Active") if doc.is_active else _("Deactivated"))
	return doc.name


@frappe.whitelist()
def create_movement(entry_type, warehouse, items, posting_date=None, remarks=None):
	"""Create & submit a Location Stock Movement (the In/Out document) from the UI.

	`items` is a JSON list of {item_code, qty, source_location, target_location}.
	All location-balance rules and the real-stock (Bin) cap are enforced by the
	Location Stock Movement controller; no GL / Stock Ledger Entry is ever posted.
	"""
	_require_preparer()
	rows = frappe.parse_json(items)
	clean = []
	for r in rows:
		if not r.get("item_code") or flt(r.get("qty")) <= 0:
			continue
		clean.append(
			{
				"item_code": r.get("item_code"),
				"qty": flt(r.get("qty")),
				"source_location": r.get("source_location") or None,
				"target_location": r.get("target_location") or None,
			}
		)
	if not clean:
		frappe.throw(_("Add at least one item with a quantity."))
	doc = frappe.get_doc(
		{
			"doctype": "Location Stock Movement",
			"entry_type": entry_type,
			"warehouse": warehouse,
			"posting_date": posting_date or frappe.utils.nowdate(),
			"remarks": remarks,
			"items": clean,
		}
	)
	# the movement is the app's own bookkeeping: the person on the screen is moving
	# stock between shelves, not filing a document of this kind by hand
	doc.flags.ignore_permissions = True
	doc.insert(ignore_permissions=True)
	doc.submit()
	return doc.name


# ======================================================================
# moving an item by hand — find it, then say how much goes where
# ======================================================================
def _unassigned_of(warehouse):
	from isoft_warehouse_location_management.isoft_location_manager.doctype.warehouse_location.warehouse_location import (
		get_unassigned_location,
	)

	return get_unassigned_location(warehouse)


@frappe.whitelist()
def move_search_items(q=None, warehouse=None, limit=12):
	"""Items that are actually in this warehouse, by code, name or barcode.

	Only what is here: moving something the warehouse does not hold is not a move, and
	offering it would be offering a dead end.
	"""
	_require_access()
	q = (q or "").strip()
	if not q:
		return []
	scope = _scope(warehouse)
	cond, params = _wh_cond(scope, "b.warehouse")
	like = "%{0}%".format(q)
	scanned = _items_by_barcode(q)
	parts = ["b.item_code like %s", "i.item_name like %s"]
	args = [like, like]
	if scanned:
		parts.append("b.item_code in %s")
		args.append(tuple(scanned))
	rows = frappe.db.sql(
		"""select b.item_code, i.item_name, i.stock_uom, sum(b.actual_qty) as qty
		   from `tabBin` b join `tabItem` i on i.name = b.item_code
		   where b.actual_qty > 0 {cond} and ({match})
		   group by b.item_code, i.item_name, i.stock_uom
		   order by (b.item_code = %s) desc, b.item_code asc
		   limit %s""".format(cond=cond, match=" or ".join(parts)),
		tuple(params) + tuple(args) + (q, cint(limit) or 12),
		as_dict=True,
	)
	barcodes = _barcodes_for([r.item_code for r in rows])
	for r in rows:
		r["barcode"] = barcodes.get(r.item_code)
	return rows


@frappe.whitelist()
def item_stock_by_location(item_code):
	"""Where an item's stock is sitting, for the preview on the Item form.

	ERPNext's Stock Levels panel answers "how much, and in which warehouse". Opening
	the item is the moment you want the rest of that sentence: which shelf, and how
	much of it is still not put away. This is the same numbers one level down.

	Read-only and deliberately quiet. It needs no location role — anyone who may read
	the Item sees it, as they already do on the documents they work with — and it
	never throws: a preview that popped an error dialog on an Item the module does
	not cover would be worse than no preview. Warehouses the user may not see are
	dropped by the same scope as the rest of the app, and warehouses that do not use
	locations are left to the panel above.
	"""
	from isoft_warehouse_location_management.isoft_location_manager.api import (
		enabled_warehouse_set,
		is_enabled,
	)
	from isoft_warehouse_location_management.isoft_location_manager.doctype.location_stock.location_stock import (
		bin_qty,
		unassigned_qty,
	)

	empty = {"warehouses": [], "uom": None}
	if not is_enabled() or not item_code:
		return empty
	if not frappe.has_permission("Item", "read", doc=item_code):
		return empty

	held = frappe.db.sql(
		"""select ls.warehouse, wl.location_code, wl.location_name, wl.pick_priority, ls.qty
		   from `tabLocation Stock` ls
		   join `tabWarehouse Location` wl on wl.name = ls.location
		   where ls.item_code = %s and ls.qty > 0 and wl.is_unassigned = 0""",
		(item_code,),
		as_dict=True,
	)
	names = {r.warehouse for r in held}
	names |= set(
		frappe.db.sql_list(
			"select warehouse from `tabBin` where item_code = %s and actual_qty > 0", (item_code,)
		)
	)
	scope = _scope()
	allowed = enabled_warehouse_set()
	names = {
		w
		for w in names
		if (scope is None or w in scope) and (allowed is None or w in allowed)
	}

	out = []
	for wh in sorted(names, key=natural_key):
		rows = sort_locations([r for r in held if r.warehouse == wh])
		loose = flt(unassigned_qty(wh, item_code))
		placed = sum(flt(r.qty) for r in rows)
		if placed <= TOL and loose <= TOL:
			continue
		out.append(
			{
				"warehouse": wh,
				"on_hand": flt(bin_qty(wh, item_code)),
				"placed": placed,
				"unassigned": loose,
				"places": [
					{
						"code": r.location_code,
						"label": r.location_name or r.location_code,
						"qty": flt(r.qty),
					}
					for r in rows
				],
			}
		)
	return {"uom": frappe.db.get_value("Item", item_code, "stock_uom"), "warehouses": out}


@frappe.whitelist()
def item_placement(item_code, warehouse=None):
	"""Where this item is right now, warehouse by warehouse, and where it could go.

	Unassigned stock is listed like any other row, because taking something off a shelf
	and putting something away are the same gesture seen from either end.
	"""
	_require_access()
	from isoft_warehouse_location_management.isoft_location_manager.doctype.location_stock.location_stock import (
		bin_qty,
		unassigned_qty,
	)

	item = frappe.db.get_value("Item", item_code, ["item_name", "stock_uom"], as_dict=True)
	if not item:
		frappe.throw(_("There is no item {0}.").format(item_code))

	scope = _scope(warehouse)
	held = frappe.db.sql(
		"""select ls.warehouse, ls.location, wl.location_code, wl.location_name, ls.qty
		   from `tabLocation Stock` ls
		   join `tabWarehouse Location` wl on wl.name = ls.location
		   where ls.item_code = %s and ls.qty > 0 and wl.is_unassigned = 0""",
		(item_code,),
		as_dict=True,
	)
	warehouses = {r.warehouse for r in held if scope is None or r.warehouse in scope}
	for wh in frappe.db.sql_list(
		"""select distinct warehouse from `tabBin` where item_code = %s and actual_qty > 0""", (item_code,)
	):
		if (scope is None or wh in scope) and is_warehouse_enabled(wh):
			warehouses.add(wh)

	out = []
	for wh in sorted(warehouses, key=natural_key):
		rows = sort_locations([r for r in held if r.warehouse == wh])
		loose = flt(unassigned_qty(wh, item_code))
		places = [
			{
				"location": r.location, "code": r.location_code,
				"label": r.location_name or r.location_code, "qty": flt(r.qty), "is_unassigned": 0,
			}
			for r in rows
		]
		if loose > 0:
			places.append({
				"location": _unassigned_of(wh), "code": _("Not put away"),
				"label": _("Not put away"), "qty": loose, "is_unassigned": 1,
			})
		destinations = [
			{"location": l.name, "label": l.location_name or l.location_code, "code": l.location_code}
			for l in sort_locations(frappe.get_all(
				"Warehouse Location",
				filters={"warehouse": wh, "is_active": 1, "is_unassigned": 0},
				fields=["name", "location_code", "location_name", "pick_priority", "is_unassigned", "warehouse"],
				limit_page_length=0,
			))
		]
		out.append({
			"warehouse": wh,
			"on_hand": flt(bin_qty(wh, item_code)),
			"places": places,
			"destinations": destinations,
			"unassigned": _unassigned_of(wh),
		})
	return {
		"item_code": item_code, "item_name": item.item_name, "uom": item.stock_uom,
		"barcode": _barcodes_for([item_code]).get(item_code),
		"warehouses": out,
	}


@frappe.whitelist()
def putaway_items(warehouse, to_location, items):
	"""Put several loose items away on one shelf, as one movement.

	A trolley of loose stock going onto a rack is one decision, not twelve, so the
	ledger records it as one document. What is loose is read again here rather than
	trusted from the screen: the dock may have been open a while, and somebody else may
	have sold the very thing being put away. Whatever is still there moves, and the
	lines that fell short say so instead of failing the lot.
	"""
	_require_preparer()
	from isoft_warehouse_location_management.isoft_location_manager.doctype.location_stock.location_stock import (
		unassigned_qty,
	)

	scope = _scope(None)
	if scope is not None and warehouse not in scope:
		frappe.throw(_("Warehouse {0} is not in your scope.").format(warehouse))
	if not to_location:
		frappe.throw(_("Choose where to put it."))

	loc = frappe.db.get_value(
		"Warehouse Location", to_location,
		["warehouse", "is_unassigned", "is_active"], as_dict=True,
	)
	if not loc:
		frappe.throw(_("Location {0} no longer exists.").format(to_location))
	if loc.warehouse != warehouse:
		frappe.throw(
			_("Location {0} belongs to {1}, not to {2}.").format(to_location, loc.warehouse, warehouse)
		)
	if loc.is_unassigned:
		frappe.throw(_("{0} is where loose stock already is — choose a shelf.").format(to_location))
	if not loc.is_active:
		frappe.throw(_("Location {0} is not active.").format(to_location))

	unassigned = _unassigned_of(warehouse)
	rows, problems = [], []
	for r in (frappe.parse_json(items) if isinstance(items, str) else (items or [])):
		code = (r.get("item_code") or "").strip()
		want = flt(r.get("qty"))
		if not code or want <= 0:
			continue
		loose = flt(unassigned_qty(warehouse, code))
		take = min(want, loose)
		if take <= TOL:
			problems.append(_("{0} has nothing loose in {1} any more.").format(code, warehouse))
			continue
		if take + TOL < want:
			problems.append(
				_("{0}: only {1} was still loose, so that is what moved.").format(code, flt(take))
			)
		rows.append({
			"item_code": code, "qty": take,
			"source_location": unassigned, "target_location": to_location,
		})

	if not rows:
		return {
			"ok": False, "moved": 0, "items": 0,
			"problems": problems or [_("Nothing to put away.")],
		}

	doc = frappe.get_doc({
		"doctype": "Location Stock Movement",
		"entry_type": "Stock In",
		"warehouse": warehouse,
		"posting_date": frappe.utils.nowdate(),
		"remarks": _("Put away from the unassigned bar"),
		"items": rows,
	})
	doc.flags.ignore_permissions = True
	doc.insert(ignore_permissions=True)
	doc.submit()

	return {
		"ok": not problems,
		"movement": doc.name,
		"items": len(rows),
		"moved": sum(flt(r["qty"]) for r in rows),
		"to_location": to_location,
		"problems": problems,
	}


@frappe.whitelist()
def move_item(warehouse, item_code, to_location, rows, remarks=None):
	"""Move one item from one or more locations into another, in a single document.

	Every row is one leg of the same move, so they are recorded together: the ledger
	then reads as the one decision it was, rather than as three unrelated movements.
	"""
	_require_preparer()
	scope = _scope(None)
	if scope is not None and warehouse not in scope:
		frappe.throw(_("Warehouse {0} is not in your scope.").format(warehouse))

	unassigned = _unassigned_of(warehouse)
	target = to_location or unassigned
	legs = []
	for r in frappe.parse_json(rows) if isinstance(rows, str) else (rows or []):
		source = (r.get("from_location") or "").strip() or unassigned
		qty = flt(r.get("qty"))
		if qty <= 0:
			continue
		if source == target:
			continue
		legs.append({"item_code": item_code, "qty": qty, "source_location": source, "target_location": target})
	if not legs:
		frappe.throw(_("Enter how much to move, on at least one location."))

	for leg in legs:
		for side in ("source_location", "target_location"):
			wh = frappe.db.get_value("Warehouse Location", leg[side], "warehouse")
			if wh != warehouse:
				frappe.throw(
					_("Location {0} belongs to {1}, not to {2}.").format(leg[side], wh, warehouse)
				)

	# One document per kind of move: the controller reads an entry type, and putting
	# stock away, taking it off a shelf and moving it between two are not the same thing.
	def kind(leg):
		if leg["source_location"] == unassigned:
			return "Stock In"
		if leg["target_location"] == unassigned:
			return "Stock Out"
		return "Transfer"

	made, moved = [], 0.0
	for entry_type in ("Stock In", "Transfer", "Stock Out"):
		batch = [l for l in legs if kind(l) == entry_type]
		if not batch:
			continue
		doc = frappe.get_doc({
			"doctype": "Location Stock Movement",
			"entry_type": entry_type,
			"warehouse": warehouse,
			"posting_date": frappe.utils.nowdate(),
			"remarks": remarks or _("Moved by hand"),
			"items": batch,
		})
		doc.flags.ignore_permissions = True
		doc.insert(ignore_permissions=True)
		doc.submit()
		made.append(doc.name)
		moved += sum(flt(l["qty"]) for l in batch)

	return {"movements": made, "qty": moved, "to_location": target}

@frappe.whitelist()
def create_stock_entry(entry_type, items, source_warehouse=None, target_warehouse=None, posting_date=None):
	"""Create & submit a real ERPNext Stock Entry on behalf of a Location Manager.

	Costs are not exposed: receipts fall back to the item's valuation (or zero-valuation
	allowed); issues/transfers use existing stock valuation. Serial numbers are passed
	through when the item requires them. Location picks feed the Stock Entry hook, which
	mirrors them into cost-free Location Stock Movements.
	"""
	import re

	from isoft_warehouse_location_management.isoft_location_manager.api import is_warehouse_enabled, log_activity

	if not ({"Location Manager", "System Manager"} & _roles()):
		frappe.throw(_("Only a Location Manager can create stock transactions."), frappe.PermissionError)
	if entry_type not in ("Material Receipt", "Material Issue", "Material Transfer"):
		frappe.throw(_("Invalid transaction type."))

	for wh in (source_warehouse, target_warehouse):
		if wh and not is_warehouse_enabled(wh):
			frappe.throw(_("Warehouse {0} is not enabled for Isoft Location Manager.").format(wh))
	if entry_type in ("Material Issue", "Material Transfer") and not source_warehouse:
		frappe.throw(_("Select a source warehouse."))
	if entry_type in ("Material Receipt", "Material Transfer") and not target_warehouse:
		frappe.throw(_("Select a target warehouse."))

	rows = frappe.parse_json(items)
	se = frappe.new_doc("Stock Entry")
	se.stock_entry_type = entry_type
	company_wh = target_warehouse or source_warehouse
	se.company = frappe.db.get_value("Warehouse", company_wh, "company") or frappe.defaults.get_user_default("Company")
	if posting_date:
		se.set_posting_time = 1
		se.posting_date = posting_date

	# Difference (stock adjustment) account is needed for Receipt/Issue value offset.
	diff_account = None
	if entry_type in ("Material Receipt", "Material Issue"):
		diff_account = (
			frappe.get_cached_value("Company", se.company, "stock_adjustment_account")
			or frappe.db.get_value("Account", {"company": se.company, "account_type": "Stock Adjustment", "is_group": 0}, "name")
			or frappe.db.get_value("Account", {"company": se.company, "account_type": "Temporary", "is_group": 0}, "name")
		)
		if not diff_account:
			frappe.throw(_("Set a default Stock Adjustment Account for company {0} to post receipts/issues.").format(se.company))

	for r in rows:
		item = r.get("item_code")
		qty = flt(r.get("qty"))
		if not item or qty <= 0:
			continue
		serial = r.get("serial_no") or ""
		serial = "\n".join([s for s in re.split(r"[\s,]+", serial) if s]) or None
		stock_uom = frappe.db.get_value("Item", item, "stock_uom")
		line = {"item_code": item, "qty": qty, "serial_no": serial,
			"uom": stock_uom, "stock_uom": stock_uom, "conversion_factor": 1}
		if entry_type == "Material Receipt":
			line["t_warehouse"] = target_warehouse
			line["custom_to_location"] = r.get("to_location") or None
			line["expense_account"] = diff_account
			val = flt(frappe.db.get_value("Item", item, "valuation_rate"))
			if val:
				line["basic_rate"] = val
			else:
				line["allow_zero_valuation_rate"] = 1
		elif entry_type == "Material Issue":
			line["s_warehouse"] = source_warehouse
			line["custom_from_location"] = r.get("from_location") or None
			line["expense_account"] = diff_account
		else:  # Material Transfer
			line["s_warehouse"] = source_warehouse
			line["t_warehouse"] = target_warehouse
			line["custom_from_location"] = r.get("from_location") or None
			line["custom_to_location"] = r.get("to_location") or None
		se.append("items", line)

	if not se.items:
		frappe.throw(_("Add at least one item with a quantity."))

	se.flags.ignore_permissions = True
	se.insert(ignore_permissions=True)
	se.submit()
	log_activity("Movement", "Stock Entry (" + entry_type + ")", se.name, warehouse=company_wh,
		reference_type="Stock Entry", message=_("{0} item line(s)").format(len(se.items)))
	return se.name


@frappe.whitelist()
def get_available_serials(item_code, warehouse, search=None):
	"""Serial numbers of an item currently in a warehouse (for issue/transfer picking)."""
	_require_access()
	if not item_code or not warehouse:
		return []
	filters = {"item_code": item_code, "warehouse": warehouse}
	if search:
		filters["name"] = ["like", f"%{search}%"]
	return frappe.get_all("Serial No", filters=filters, pluck="name", order_by="name asc", limit_page_length=100)


@frappe.whitelist()
def get_movements(warehouse=None, limit=60):
	# The movement records are kept to be audited, not worked from, so reading them is a
	# System Manager's business — the same rule the doctype itself now carries. Leaving
	# these open would have let through the API exactly what the doctype refuses.
	_require_admin()
	scope = _scope(warehouse)
	rows = frappe.get_all(
		"Location Stock Movement",
		filters={"docstatus": ["<", 2]},
		fields=["name", "entry_type", "warehouse", "posting_date", "docstatus", "remarks"],
		order_by="creation desc",
		limit_page_length=int(limit),
	)
	if scope is not None:
		rows = [r for r in rows if r.warehouse in scope]
	return rows


@frappe.whitelist()
def get_logs(category=None, user=None, search=None, warehouse=None, limit=200):
	"""Audit trail for requests / locations / movements, newest first."""
	_require_access()
	scope = _scope(warehouse)
	filters = {}
	if category and category != "all":
		filters["category"] = category
	if user:
		filters["user"] = user
	rows = frappe.get_all(
		"Picking Log",
		filters=filters,
		fields=["activity_datetime", "user", "category", "action", "reference_name", "warehouse", "message"],
		order_by="activity_datetime desc",
		limit_page_length=int(limit),
	)
	if scope is not None:
		rows = [r for r in rows if (not r.warehouse) or r.warehouse in scope]
	if search:
		s = search.lower()
		rows = [
			r for r in rows
			if s in (r.reference_name or "").lower() or s in (r.message or "").lower() or s in (r.user or "").lower()
		]
	return rows


@frappe.whitelist()
def get_log_users():
	"""Distinct users that appear in the log (for the filter dropdown)."""
	_require_access()
	return [r.user for r in frappe.get_all("Picking Log", fields=["user"], group_by="user", order_by="user asc") if r.user]


# ======================================================================
# requests manager
# ======================================================================
_BUCKET = {
	"open": ["Requested"],
	"in_progress": ["In Progress"],
	"closed": ["Prepared", "Cancelled"],
}


# The switches that change how the module behaves. Every one is global — on or off for
# the whole site — because a rule that holds for some items or some locations and not
# others is a rule nobody can state, let alone rely on.
SWITCHES = (
	"enabled",
	"enable_stock_entry",
	"enable_delivery_note",
	"enable_pos",
	"enable_purchase",
	"auto_resolve_locations",
	"ask_when_ambiguous",
	"allow_location_on_in",
	"allow_pick_from_unassigned",
	"require_location_on_out",
	"remove_empty_lines",
	"show_empty_lines",
)


@frappe.whitelist()
def get_settings():
	_require_admin()
	from isoft_warehouse_location_management.isoft_location_manager.api import setting

	out = {
		"theme_color": doc_theme(),
		"stock_validation": frappe.db.get_single_value("Picking Settings", "stock_validation") or "Block",
		"default_warehouse": frappe.db.get_single_value("Picking Settings", "default_warehouse"),
		"enabled_warehouses": [
			r.warehouse for r in frappe.get_single("Picking Settings").enabled_warehouses
		],
	}
	# read through `setting`, so a switch that has never been saved reports its documented
	# default rather than the 0 a missing Check row would otherwise look like
	for name in SWITCHES:
		out[name] = 1 if setting(name) else 0
	return out


def doc_theme():
	return frappe.db.get_single_value("Picking Settings", "theme_color") or "Blue"


@frappe.whitelist()
def save_settings(theme_color=None, stock_validation=None, default_warehouse=None,
		enabled_warehouses=None, switches=None):
	_require_admin()
	doc = frappe.get_single("Picking Settings")
	for name, value in (frappe.parse_json(switches) if switches else {}).items():
		if name in SWITCHES:
			doc.set(name, cint(value))
	if theme_color:
		doc.theme_color = theme_color
	if stock_validation:
		doc.stock_validation = stock_validation
	doc.default_warehouse = default_warehouse or None
	if enabled_warehouses is not None:
		doc.enabled_warehouses = []
		for wh in frappe.parse_json(enabled_warehouses):
			if wh:
				doc.append("enabled_warehouses", {"warehouse": wh})
	doc.flags.ignore_permissions = True
	doc.save(ignore_permissions=True)
	# Switching the rule on applies it to what is already there, rather than only to the
	# lines that empty from now on — half a warehouse under each rule would be worse
	# than either.
	if cint(doc.remove_empty_lines):
		frappe.db.sql("delete from `tabLocation Stock` where abs(qty) <= 0.000001")
	return {"ok": True}


# ----------------------------------------------------------------------
# Zones
# ----------------------------------------------------------------------
# A zone groups the locations of one warehouse — an aisle, a cold room, a returns
# corner. Nothing about picking depends on it: stock lives in a location, and a
# warehouse that never creates a zone behaves exactly as it did before.


@frappe.whitelist()
def get_zones(warehouse=None, with_counts=1):
	"""Zones in scope, in display order, optionally with what they hold."""
	_require_access()
	scope = _scope(warehouse)
	filters = {}
	if scope is not None:
		filters["warehouse"] = ["in", list(scope)]
	zones = frappe.get_all(
		"Warehouse Zone",
		filters=filters,
		fields=["name", "zone_code", "zone_name", "warehouse", "description", "is_active"],
		order_by="warehouse asc, zone_code asc",
		limit_page_length=0,
	)
	zones = sort_zones(zones)
	if not cint(with_counts) or not zones:
		return zones

	names = [z.name for z in zones]
	counts = frappe.db.sql(
		"""select zone, count(*) as n from `tabWarehouse Location`
		   where zone in %(names)s and is_active = 1 and ifnull(is_unassigned, 0) = 0
		   group by zone""",
		{"names": names},
		as_dict=True,
	)
	by_zone = {r.zone: cint(r.n) for r in counts}
	for z in zones:
		z["location_count"] = by_zone.get(z.name, 0)
	return zones


def _rename_zone(doc, new_code):
	"""Give a zone a different code, which is part of its name."""
	new_code = (new_code or "").strip().upper()
	if not new_code or new_code == doc.zone_code:
		return doc.name
	if frappe.db.exists("Warehouse Zone", {
		"warehouse": doc.warehouse, "zone_code": new_code, "name": ["!=", doc.name],
	}):
		frappe.throw(_("{0} already has a zone called {1}.").format(doc.warehouse, new_code))

	old = doc.name
	prefix = doc.warehouse_prefix or warehouse_prefix(doc.warehouse)
	new = "{0}-Z-{1}".format(prefix, new_code)
	if new != old:
		if frappe.db.exists("Warehouse Zone", new):
			frappe.throw(_("{0} already has a zone called {1}.").format(doc.warehouse, new_code))
		frappe.rename_doc("Warehouse Zone", old, new, force=True, show_alert=False)
	frappe.db.set_value("Warehouse Zone", new, "zone_code", new_code, update_modified=False)
	return new


@frappe.whitelist()
def save_zone(warehouse, zone_code, zone_name=None, description=None,
		is_active=1, name=None):
	"""Create or rename a zone. The code is the identity; the name is for reading."""
	_require_manage()
	if warehouse not in (_scope(None) or {warehouse}):
		frappe.throw(_("Warehouse {0} is not in your scope.").format(warehouse))

	if name and frappe.db.exists("Warehouse Zone", name):
		doc = frappe.get_doc("Warehouse Zone", name)
		# The code is part of the zone's name, and autoname only runs on insert — so
		# changing the code on an existing zone used to leave the record answering to the
		# old one. Renaming it properly keeps the two in step; the locations filed under
		# it follow, because that is a Link.
		code = (zone_code or "").strip().upper()
		if code and code != doc.zone_code:
			name = _rename_zone(doc, code)
			doc = frappe.get_doc("Warehouse Zone", name)
	else:
		doc = frappe.new_doc("Warehouse Zone")
		doc.warehouse = warehouse

	doc.zone_code = (zone_code or "").strip().upper()
	doc.zone_name = (zone_name or "").strip() or doc.zone_code.title()
	doc.description = description
	doc.is_active = cint(is_active)
	doc.flags.ignore_permissions = True
	doc.save(ignore_permissions=True)
	return {"ok": True, "name": doc.name, "zone_code": doc.zone_code, "zone_name": doc.zone_name}


@frappe.whitelist()
def delete_zone(name):
	"""Remove a zone. Its locations are simply unfiled — no stock moves."""
	_require_manage()
	if not frappe.db.exists("Warehouse Zone", name):
		return {"ok": True, "unfiled": 0}
	freed = frappe.db.count("Warehouse Location", {"zone": name})
	doc = frappe.get_doc("Warehouse Zone", name)
	doc.flags.ignore_permissions = True
	doc.delete()
	return {"ok": True, "unfiled": freed}


@frappe.whitelist()
def remove_item_from_location(location, item_code):
	"""Take an item off a location entirely.

	Setting a quantity to zero returns the stock but leaves the row behind, which is how
	a location remembers that an item belongs there. Sometimes that memory is the thing
	to get rid of — the item was put on the wrong shelf, or it is not kept there any
	more. This returns whatever is held to unassigned stock and then removes the row, so
	the location stops listing the item at all.

	Nothing is destroyed either way: the goods stay in the warehouse.
	"""
	_require_preparer()
	loc = frappe.db.get_value(
		"Warehouse Location", location, ["name", "warehouse", "is_unassigned"], as_dict=True
	)
	if not loc:
		frappe.throw(_("Location {0} does not exist.").format(location))
	if cint(loc.is_unassigned):
		frappe.throw(
			_("Unassigned stock is whatever is left over — put the item on a location to change it.")
		)
	if loc.warehouse not in (_scope(None) or {loc.warehouse}):
		frappe.throw(_("Warehouse {0} is not in your scope.").format(loc.warehouse))

	row = frappe.db.get_value(
		"Location Stock", {"location": location, "item_code": item_code}, ["name", "qty"], as_dict=True
	)
	if not row:
		return {"ok": True, "returned": 0}

	returned = flt(row.qty)
	if returned > TOL:
		# through the board's own path, so the ledger says where it went
		move_between_locations(loc.warehouse, item_code, location, None, returned)

	# re-read: the movement above zeroes the row rather than removing it
	name = frappe.db.get_value("Location Stock", {"location": location, "item_code": item_code}, "name")
	if name:
		frappe.delete_doc("Location Stock", name, ignore_permissions=True, force=True)

	# it can hardly be the pick location for an item it no longer holds
	if frappe.db.exists("Item Default Location", {"location": location, "parent": item_code}):
		set_item_default_location(item_code, loc.warehouse, location, "out", 0)

	return {"ok": True, "returned": returned}


@frappe.whitelist()
def location_delete_preview(name):
	"""What deleting this location would mean, before anyone confirms it."""
	_require_access()
	loc = frappe.db.get_value(
		"Warehouse Location", name, ["name", "location_code", "warehouse", "is_unassigned"], as_dict=True
	)
	if not loc:
		frappe.throw(_("Location {0} does not exist.").format(name))

	rows = frappe.get_all(
		"Location Stock",
		filters={"location": name, "qty": [">", 0]},
		fields=["item_code", "item_name", "qty"],
		order_by="item_code",
		limit_page_length=0,
	)
	return {
		"location": loc.name,
		"label": loc.location_code or loc.name,
		"warehouse": loc.warehouse,
		"is_unassigned": cint(loc.is_unassigned),
		"items": rows,
		"item_count": len(rows),
		"total_qty": sum(flt(r.qty) for r in rows),
		"declared_for": frappe.db.count("Item Default Location", {"location": name}),
	}


@frappe.whitelist()
def delete_location(name):
	"""Remove a location, returning anything it holds to unassigned stock.

	Nothing is destroyed. The stock stays in the warehouse; it simply stops being
	claimed by a location, which is what unassigned stock *is* — the remainder the
	partition does not account for. So the movement is recorded the same way any other
	re-shelving is, and the totals do not move.
	"""
	_require_manage()
	loc = frappe.db.get_value(
		"Warehouse Location", name, ["name", "warehouse", "is_unassigned"], as_dict=True
	)
	if not loc:
		frappe.throw(_("Location {0} does not exist.").format(name))
	if cint(loc.is_unassigned):
		frappe.throw(
			_("Unassigned stock is derived, not stored — there is nothing there to delete.")
		)
	if loc.warehouse not in (_scope(None) or {loc.warehouse}):
		frappe.throw(_("Warehouse {0} is not in your scope.").format(loc.warehouse))

	# empty it first, through the same path the board uses, so the ledger shows where
	# the stock went rather than it simply vanishing from a location one day
	emptied = []
	for r in frappe.get_all(
		"Location Stock", filters={"location": name, "qty": [">", 0]},
		fields=["item_code", "qty"], limit_page_length=0,
	):
		move_between_locations(loc.warehouse, r.item_code, name, None, flt(r.qty))
		emptied.append({"item_code": r.item_code, "qty": flt(r.qty)})

	# the zero-balance rows are bookkeeping for a location that is about to stop existing
	for row in frappe.get_all("Location Stock", filters={"location": name}, pluck="name"):
		frappe.delete_doc("Location Stock", row, ignore_permissions=True, force=True)

	# an item that named this as its pick location no longer has one. Cleared through the
	# app's own path so the Item document is saved properly rather than edited underneath
	# it, which would leave a stale child table in the document cache.
	declared = frappe.get_all(
		"Item Default Location",
		filters={"location": name, "parenttype": "Item"},
		fields=["parent"], limit_page_length=0,
	)
	for parent in {r.parent for r in declared}:
		set_item_default_location(parent, loc.warehouse, name, "out", 0)

	# `force` skips only the link check, and the ledger points here on purpose: every
	# movement that ever touched this location names it, including the ones just made
	# emptying it. History is not rewritten when a location is retired — those entries
	# keep the name they were written with, and the ledger still reads correctly.
	# `on_trash` still runs, so the guard against deleting unassigned stock stays live.
	frappe.delete_doc("Warehouse Location", name, force=1, ignore_permissions=True)

	from isoft_warehouse_location_management.isoft_location_manager.api import log_activity

	# "Location" is one of the log's fixed categories; the action carries the detail
	log_activity(
		"Location",
		_("Deleted {0} — {1} item(s) returned to unassigned stock").format(name, len(emptied)),
		warehouse=loc.warehouse,
	)
	return {"ok": True, "returned": emptied}


@frappe.whitelist()
def locations_delete_preview(names):
	"""What deleting all of these would mean, before anyone confirms it."""
	_require_access()
	names = frappe.parse_json(names) if isinstance(names, str) else (names or [])
	scope = _scope(None)
	rows, refused, items, qty, declared = [], [], 0, 0.0, 0
	for name in names:
		loc = frappe.db.get_value(
			"Warehouse Location", name,
			["name", "location_code", "location_name", "warehouse", "is_unassigned"], as_dict=True,
		)
		if not loc:
			refused.append({"location": name, "reason": _("no longer exists")})
			continue
		if cint(loc.is_unassigned):
			refused.append({"location": loc.location_code or name, "reason": _("unassigned stock is not a location")})
			continue
		if scope is not None and loc.warehouse not in scope:
			refused.append({"location": loc.location_code or name, "reason": _("not in your warehouses")})
			continue
		held = frappe.get_all(
			"Location Stock", filters={"location": name, "qty": [">", 0]},
			fields=["item_code", "qty"], limit_page_length=0,
		)
		mine = frappe.db.count("Item Default Location", {"location": name})
		items += len(held)
		qty += sum(flt(r.qty) for r in held)
		declared += mine
		rows.append({
			"location": loc.name,
			"label": loc.location_name or loc.location_code or loc.name,
			"code": loc.location_code,
			"warehouse": loc.warehouse,
			"item_count": len(held),
			"total_qty": sum(flt(r.qty) for r in held),
			"declared_for": mine,
		})
	return {
		"locations": rows, "refused": refused, "location_count": len(rows),
		"item_count": items, "total_qty": qty, "declared_for": declared,
	}


@frappe.whitelist()
def delete_locations(names):
	"""Delete several locations at once.

	Each goes through the same path as deleting one, so whatever they hold is returned
	to unassigned stock and the ledger records where it went. One failure takes the
	whole set down with it: a half-done bulk delete is worse than none, because nobody
	could tell afterwards which half happened.
	"""
	_require_manage()
	names = frappe.parse_json(names) if isinstance(names, str) else (names or [])
	preview = locations_delete_preview(frappe.as_json(names))
	done, returned = [], 0
	for row in preview["locations"]:
		result = delete_location(row["location"])
		done.append(row["label"])
		returned += len((result or {}).get("returned") or [])
	return {
		"deleted": done, "count": len(done), "returned": returned,
		"refused": preview["refused"],
	}

@frappe.whitelist()
def set_location_zone(locations, zone=None):
	"""File one or more locations under a zone (or unfile them with an empty zone).

	Filing is not a stock movement: the goods do not move, only the way the warehouse
	is described. So this writes the link and nothing else.
	"""
	_require_manage()
	names = frappe.parse_json(locations) if isinstance(locations, str) else locations
	if isinstance(names, str):
		names = [names]
	names = [n for n in (names or []) if n]
	if not names:
		return {"ok": True, "moved": 0}

	zone_wh = frappe.db.get_value("Warehouse Zone", zone, "warehouse") if zone else None
	if zone and not zone_wh:
		frappe.throw(_("Zone {0} no longer exists.").format(zone))

	moved, problems = 0, []
	for name in names:
		loc = frappe.db.get_value(
			"Warehouse Location", name, ["warehouse", "is_unassigned"], as_dict=True
		)
		if not loc:
			problems.append(_("{0} no longer exists.").format(name))
			continue
		if loc.is_unassigned:
			problems.append(_("{0} is unassigned stock and is not part of any zone.").format(name))
			continue
		if zone and loc.warehouse != zone_wh:
			problems.append(
				_("{0} is in {1}, but that zone belongs to {2}.").format(name, loc.warehouse, zone_wh)
			)
			continue
		frappe.db.set_value("Warehouse Location", name, "zone", zone or None, update_modified=False)
		moved += 1

	return {"ok": not problems, "moved": moved, "problems": problems}


# ----------------------------------------------------------------------
# Import / export
# ----------------------------------------------------------------------
# Thin pass-throughs so the page can reach the transfer module the same way it reaches
# everything else. The work, and every check, lives in transfer.py.


@frappe.whitelist()
def transfer_read(content, filename=None):
	from isoft_warehouse_location_management.isoft_location_manager import transfer

	return transfer.read_upload(content, filename)


@frappe.whitelist()
def transfer_check(sheets):
	from isoft_warehouse_location_management.isoft_location_manager import transfer

	return transfer.check_sheets(sheets)


@frappe.whitelist()
def transfer_apply(sheets):
	from isoft_warehouse_location_management.isoft_location_manager import transfer

	return transfer.apply_sheets(sheets)


# ======================================================================
# location inventory — count a location, post the difference
# ======================================================================
# A count sheet is the system quantity beside a counted quantity that starts blank.
# Blank means "not counted yet", which is not zero: only counted lines are ever posted.
def _inventory_location(location):
	"""The location being counted — refused unless it is a real one the user may see."""
	if not location:
		frappe.throw(_("Choose the location being counted."))
	loc = frappe.db.get_value(
		"Warehouse Location",
		location,
		["name", "warehouse", "location_code", "location_name", "is_active", "is_unassigned"],
		as_dict=True,
	)
	if not loc:
		frappe.throw(_("Location {0} does not exist.").format(location))
	if loc.is_unassigned:
		frappe.throw(_("Unassigned stock is whatever is not on a location, so it cannot be counted as one."))
	scope = _scope(None)
	if scope is not None and loc.warehouse not in scope:
		frappe.throw(_("Not permitted."), frappe.PermissionError)
	return loc


def _inventory_row(item_code, system_qty, item_name=None, is_counted=0, counted_qty=0, current_qty=None):
	item = frappe.db.get_value(
		"Item",
		item_code,
		["item_name", "stock_uom", "is_stock_item", "has_serial_no", "has_batch_no"],
		as_dict=True,
	) or frappe._dict()
	# A quantity alone cannot say which serial numbers or batches are on the shelf, so
	# those lines are shown but cannot be counted here.
	unsupported = None
	if item.has_serial_no:
		unsupported = "serial"
	elif item.has_batch_no:
		unsupported = "batch"
	elif not item.is_stock_item:
		unsupported = "not_stock"
	counted = cint(is_counted)
	return {
		"item_code": item_code,
		"item_name": item_name or item.item_name or item_code,
		"stock_uom": item.stock_uom,
		"system_qty": flt(system_qty),
		# today's quantity, beside the one a counted line was taken against
		"current_qty": flt(system_qty if current_qty is None else current_qty),
		"is_counted": counted,
		"counted_qty": flt(counted_qty) if counted else 0,
		"unsupported": unsupported,
	}


@frappe.whitelist()
def inventory_locations(warehouse=None):
	"""Locations that can be counted, with what each holds and when it was last counted."""
	_require_access()
	from isoft_warehouse_location_management.isoft_location_manager.api import enabled_warehouse_set

	scope = _scope(warehouse)
	enabled = enabled_warehouse_set()
	locs = frappe.get_all(
		"Warehouse Location",
		filters={"is_active": 1, "is_unassigned": 0},
		fields=["name", "location_code", "location_name", "warehouse"],
		limit_page_length=0,
	)
	locs = [
		l for l in locs
		if (scope is None or l.warehouse in scope) and (enabled is None or l.warehouse in enabled)
	]
	held = {
		r.location: r
		for r in frappe.db.sql(
			"""select location, count(*) as items, sum(qty) as qty
			   from `tabLocation Stock` where qty > 0 group by location""",
			as_dict=True,
		)
	}
	last = {
		r.location: r.last_counted
		for r in frappe.db.sql(
			"""select location, max(posting_date) as last_counted
			   from `tabLocation Inventory` where docstatus = 1 group by location""",
			as_dict=True,
		)
	}
	out = []
	for l in sort_locations(locs):
		h = held.get(l.name) or {}
		out.append(
			{
				"name": l.name,
				"location_code": l.location_code,
				"location_name": l.location_name,
				"warehouse": l.warehouse,
				"items": cint(h.get("items")),
				"qty": flt(h.get("qty")),
				"last_counted": last.get(l.name),
			}
		)
	return out


@frappe.whitelist()
def inventory_list(warehouse=None, limit=40):
	"""Recent counts in scope. Drafts come first, so unfinished work is not lost below the fold."""
	_require_access()
	scope = _scope(warehouse)
	rows = frappe.get_all(
		"Location Inventory",
		fields=[
			"name", "location", "location_code", "warehouse", "docstatus", "posting_date",
			"counted_lines", "difference_lines", "net_difference", "stock_reconciliation",
			"counted_by", "modified",
		],
		order_by="modified desc",
		limit_page_length=400,
	)
	if scope is not None:
		rows = [r for r in rows if r.warehouse in scope]
	rows.sort(key=lambda r: r.docstatus != 0)  # stable, so newest-first holds inside each group
	return rows[: cint(limit) or 40]


@frappe.whitelist()
def inventory_sheet(location=None, name=None, inventory=None):
	"""A count sheet: an existing count, or a fresh one for a location."""
	_require_access()
	if not name and inventory and location:
		# Inside a stocktake a location has one count: open it if it already exists.
		name = frappe.db.get_value(
			"Location Inventory",
			{"inventory": inventory, "location": location, "docstatus": ("<", 2)},
			"name",
			order_by="docstatus desc, modified desc",
		)
	from isoft_warehouse_location_management.isoft_location_manager.api import natural_key
	from isoft_warehouse_location_management.isoft_location_manager.doctype.location_stock.location_stock import (
		get_balance,
	)

	if name:
		doc = frappe.get_doc("Location Inventory", name)
		loc = _inventory_location(doc.location)
		rows = []
		for r in doc.items:
			if doc.docstatus != 0:
				# a posted count is shown exactly as it was posted
				rows.append(_inventory_row(r.item_code, r.system_qty, r.item_name, r.is_counted, r.counted_qty))
				continue
			# A counted line keeps the quantity it was counted against, with today's beside it,
			# so the sheet can show a line whose stock moved since.
			now = get_balance(doc.location, r.item_code)
			base = flt(r.system_qty) if cint(r.is_counted) else now
			rows.append(_inventory_row(r.item_code, base, r.item_name, r.is_counted, r.counted_qty, now))
		head = {
			"name": doc.name,
			"inventory": doc.inventory,
			"docstatus": doc.docstatus,
			"remarks": doc.remarks,
			"posting_date": doc.posting_date,
			"counted_by": doc.counted_by,
			"stock_reconciliation": doc.stock_reconciliation,
			"location_movement": doc.location_movement,
		}
	else:
		loc = _inventory_location(location)
		stock = frappe.get_all(
			"Location Stock",
			filters={"location": loc.name, "qty": (">", 0)},
			fields=["item_code", "item_name", "qty"],
			limit_page_length=0,
		)
		rows = [_inventory_row(s.item_code, s.qty, s.item_name) for s in stock]
		rows.sort(key=lambda r: natural_key(r["item_code"]))
		head = {"name": None, "docstatus": 0, "inventory": inventory or None}

	head.update(
		{
			"location": loc.name,
			"location_code": loc.location_code,
			"location_name": loc.location_name,
			"warehouse": loc.warehouse,
			"other_drafts": frappe.get_all(
				"Location Inventory",
				filters={"location": loc.name, "docstatus": 0, "name": ("!=", head.get("name") or "")},
				pluck="name",
			),
		}
	)
	if head.get("inventory"):
		inv = frappe.db.get_value("Warehouse Inventory", head["inventory"], ["warehouse", "status"], as_dict=True)
		if not inv or inv.warehouse != loc.warehouse:
			frappe.throw(_("{0} is not an inventory of {1}.").format(head["inventory"], loc.warehouse))
		head["inventory_status"] = inv.status
	return {"head": head, "rows": rows}


@frappe.whitelist()
def inventory_find_item(location, value):
	"""A scanned barcode or a typed code, as a sheet row for this location."""
	_require_access()
	from isoft_warehouse_location_management.isoft_location_manager.doctype.location_stock.location_stock import (
		get_balance,
	)

	loc = _inventory_location(location)
	value = (value or "").strip()
	if not value:
		return None
	item_code = frappe.db.get_value("Item", value, "name") or frappe.db.get_value(
		"Item Barcode", {"barcode": value}, "parent"
	)
	if not item_code:
		return None
	return _inventory_row(item_code, get_balance(loc.name, item_code))


def _inventory_doc(data):
	data = frappe._dict(frappe.parse_json(data) if isinstance(data, str) else (data or {}))
	loc = _inventory_location(data.location)
	if data.name:
		doc = frappe.get_doc("Location Inventory", data.name)
		if doc.docstatus != 0:
			frappe.throw(_("{0} has already been posted.").format(doc.name))
		if doc.location != loc.name:
			frappe.throw(_("A count cannot change the location it is counting."))
	else:
		doc = frappe.new_doc("Location Inventory")
		doc.location = loc.name
		doc.warehouse = loc.warehouse
		doc.inventory = data.inventory or None
	# the sheet states what it showed the counter; the controller checks it again at posting
	doc.flags.from_sheet = True
	if "remarks" in data:
		doc.remarks = data.remarks
	doc.set("items", [])
	seen = set()
	for r in data.rows or []:
		r = frappe._dict(r)
		code = (r.item_code or "").strip()
		if not code or code in seen or _inventory_row(code, 0)["unsupported"]:
			continue
		seen.add(code)
		counted = cint(r.is_counted)
		doc.append(
			"items",
			{
				"item_code": code,
				"is_counted": counted,
				"counted_qty": flt(r.counted_qty) if counted else 0,
				"system_qty": flt(r.system_qty) if counted else 0,
			},
		)
	return doc


@frappe.whitelist()
def inventory_save(data):
	"""Keep a count as a draft, so a counter can stop and come back to it."""
	_require_manage()
	doc = _inventory_doc(data)
	doc.flags.ignore_permissions = True
	doc.save(ignore_permissions=True)
	return inventory_sheet(name=doc.name)


@frappe.whitelist()
def inventory_submit(data):
	"""Save and post in one step: a failure rolls both back, so nothing half-posts."""
	_require_manage()
	doc = _inventory_doc(data)
	doc.flags.ignore_permissions = True
	# submit() saves as part of submitting. Saving first as well ran every check, and wrote
	# the count, twice.
	doc.submit()
	return {
		"name": doc.name,
		"stock_reconciliation": doc.stock_reconciliation,
		"location_movement": doc.location_movement,
		"inventory": doc.inventory,
		"counted_lines": doc.counted_lines,
		"difference_lines": doc.difference_lines,
		"net_difference": doc.net_difference,
	}


@frappe.whitelist()
def inventory_cancel(name):
	"""Undo a posted count: its reconciliation and its movement are cancelled with it."""
	_require_manage()
	doc = frappe.get_doc("Location Inventory", name)
	_inventory_location(doc.location)
	if doc.docstatus != 1:
		frappe.throw(_("Only a posted count can be cancelled."))
	doc.flags.ignore_permissions = True
	doc.cancel()
	return {"name": doc.name, "docstatus": doc.docstatus}


@frappe.whitelist()
def inventory_discard(name):
	"""Throw away a draft. A posted count is cancelled instead, never deleted."""
	_require_manage()
	doc = frappe.get_doc("Location Inventory", name)
	_inventory_location(doc.location)
	if doc.docstatus != 0:
		frappe.throw(_("Only a draft can be discarded; cancel a posted count instead."))
	frappe.delete_doc("Location Inventory", name, ignore_permissions=True)
	return {"discarded": name}


# ======================================================================
# warehouse inventory — a stocktake, taken location by location
# ======================================================================
def _inventory_in_scope(name):
	inv = frappe.db.get_value("Warehouse Inventory", name, ["name", "warehouse", "status"], as_dict=True)
	if not inv:
		frappe.throw(_("Inventory {0} does not exist.").format(name))
	scope = _scope(None)
	if scope is not None and inv.warehouse not in scope:
		frappe.throw(_("Not permitted."), frappe.PermissionError)
	return inv


@frappe.whitelist()
def inventory_home(warehouse=None):
	"""Stocktakes in scope, open ones first, and the most recent counts."""
	_require_access()
	from isoft_warehouse_location_management.isoft_location_manager.doctype.warehouse_inventory.warehouse_inventory import (
		progress_counters,
	)

	scope = _scope(warehouse)
	rows = frappe.get_all(
		"Warehouse Inventory",
		fields=["name", "warehouse", "status", "started_on", "started_by", "completed_on",
		        "locations_total", "locations_done", "locations_in_progress", "difference_lines"],
		order_by="modified desc",
		limit_page_length=200,
	)
	if scope is not None:
		rows = [r for r in rows if r.warehouse in scope]
	for r in rows:
		if r.status == "Open":
			r.update(progress_counters(r.name))  # an open stocktake can move at any moment
	rows.sort(key=lambda r: r.status != "Open")  # stable, so newest-first holds in each group
	return {"inventories": rows[:60], "counts": inventory_list(warehouse)}


@frappe.whitelist()
def inventory_warehouses():
	"""Warehouses a stocktake can be taken of, with the one already open on each."""
	_require_access()
	from isoft_warehouse_location_management.isoft_location_manager.api import enabled_warehouse_set, natural_key

	scope = _scope(None)
	enabled = enabled_warehouse_set()
	open_on = {
		r.warehouse: r.name
		for r in frappe.get_all("Warehouse Inventory", filters={"status": "Open"}, fields=["name", "warehouse"])
	}
	out = []
	for r in frappe.db.sql(
		"""select wl.warehouse, count(*) as locations from `tabWarehouse Location` wl
		   join `tabWarehouse` w on w.name = wl.warehouse and w.is_group = 0
		   where wl.is_active = 1 and wl.is_unassigned = 0 group by wl.warehouse""",
		as_dict=True,
	):
		if (scope is not None and r.warehouse not in scope) or (enabled is not None and r.warehouse not in enabled):
			continue
		out.append({"warehouse": r.warehouse, "locations": cint(r.locations), "open_inventory": open_on.get(r.warehouse)})
	return sorted(out, key=lambda x: natural_key(x["warehouse"]))


@frappe.whitelist()
def inventory_start(warehouse):
	"""Open a stocktake on a warehouse. All of its locations start out waiting."""
	_require_manage()
	from isoft_warehouse_location_management.isoft_location_manager.api import is_warehouse_enabled

	# Name what is actually wrong with the warehouse before the scope check, which would
	# otherwise answer a group or a disabled warehouse with a bare "not permitted".
	wh = frappe.db.get_value("Warehouse", warehouse, ["name", "is_group"], as_dict=True)
	if not wh:
		frappe.throw(_("Warehouse {0} does not exist.").format(warehouse))
	if wh.is_group:
		frappe.throw(_("{0} is a group. Take stock of the warehouses under it, one at a time.").format(warehouse))
	if not is_warehouse_enabled(warehouse):
		frappe.throw(_("{0} is not enabled in Isoft Location Manager.").format(warehouse))
	scope = _scope(None)
	if scope is not None and warehouse not in scope:
		frappe.throw(_("Not permitted."), frappe.PermissionError)
	doc = frappe.get_doc({"doctype": "Warehouse Inventory", "warehouse": warehouse})
	doc.flags.ignore_permissions = True
	doc.insert(ignore_permissions=True)
	doc.refresh_progress()
	return {"name": doc.name}


@frappe.whitelist()
def inventory_session(name):
	"""One stocktake: its header, and every location with where it stands."""
	_require_access()
	from isoft_warehouse_location_management.isoft_location_manager.doctype.warehouse_inventory.warehouse_inventory import (
		progress,
	)

	_inventory_in_scope(name)
	doc = frappe.get_doc("Warehouse Inventory", name)
	p = progress(name, with_locations=True)
	return {
		"head": {
			"name": doc.name,
			"warehouse": doc.warehouse,
			"status": doc.status,
			"started_on": doc.started_on,
			"started_by": doc.started_by,
			"completed_on": doc.completed_on,
			"completed_by": doc.completed_by,
			"remarks": doc.remarks,
		},
		"progress": {k: p[k] for k in ("total", "done", "in_progress", "waiting", "difference_lines")},
		# What has actually been posted, which is not the same as `done`: that counts the
		# locations still standing, and a count whose shelf has since been deleted is
		# still a count this stocktake made and still belongs in its report.
		"counts": frappe.db.count("Location Inventory", {"inventory": name, "docstatus": 1}),
		"locations": p["locations"],
		"can_manage": 1 if {"Location Manager", "System Manager"} & _roles() else 0,
	}


@frappe.whitelist()
def inventory_complete(name):
	"""Close a stocktake. Counts still in progress have to be posted or discarded first."""
	_require_manage()
	_inventory_in_scope(name)
	frappe.get_doc("Warehouse Inventory", name).complete()
	return inventory_session(name)


@frappe.whitelist()
def inventory_reopen(name):
	"""Take a completed stocktake back up, unless another is open on the warehouse by now."""
	_require_manage()
	_inventory_in_scope(name)
	frappe.get_doc("Warehouse Inventory", name).reopen()
	return inventory_session(name)
