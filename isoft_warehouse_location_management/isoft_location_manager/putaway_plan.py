# Copyright (c) 2026, ISOFT LDA
# Author: Abbass Chokor
# For license information, please see license.txt
#
# Where to put an arrival away.
#
# The picking sheet answers "what do I fetch, and from which shelf". This answers the
# question at the other end of the building: a lorry has arrived, and somebody has to
# decide where each line goes. The app has always held that putting away is decided at
# the shelf by whoever is holding the goods — so this suggests rather than decides, and
# every line can be changed before it is written onto the document.
#
# The suggestion is the obvious one: the shelf where that item already lives. An item
# that is kept on A-03 should go back on A-03, and when several shelves hold it the
# fullest one wins. A warehouse with a receiving bay falls back to that; otherwise the
# line is left blank, which is not a gap — it means the goods are in the warehouse and
# not yet on a shelf.
#
# Nothing here writes anything. The rows are filled in by the form, saved by the person
# who opened it, and the stock only reaches a location when the document is submitted.

import frappe
from frappe import _
from frappe.utils import cint, flt

from isoft_warehouse_location_management.isoft_location_manager.api import (
	is_enabled,
	is_warehouse_enabled,
	setting,
	sort_locations,
)

TARGET_FIELD = "custom_to_location"


def _rows_of(doc):
	"""The arriving lines: a return takes stock out and is not put away."""
	if doc.get("is_return"):
		return []
	if doc.doctype == "Purchase Invoice" and not cint(doc.get("update_stock")):
		return []
	return [r for r in (doc.get("items") or []) if r.get("warehouse")]


def is_available(doc):
	"""Is there anything here to put away?"""
	if not is_enabled() or not setting("enable_purchase") or not setting("allow_location_on_in"):
		return False
	if cint(doc.get("docstatus")) != 0:
		# once it is submitted the goods have landed; moving them is the board's job
		return False
	return any(is_warehouse_enabled(r.get("warehouse")) for r in _rows_of(doc))


@frappe.whitelist()
def available(doctype, name):
	"""Asked by the form before it offers the button."""
	if not frappe.has_permission(doctype, "read", doc=name):
		return {"available": False}
	return {"available": bool(is_available(frappe.get_doc(doctype, name)))}


@frappe.whitelist()
def plan(doctype, name):
	"""One suggestion per arriving line, with the shelves it could go on instead.

	Read-only, and open to anyone who may write the document: choosing a location on a
	receipt is part of receiving it, not a separate privilege.
	"""
	from isoft_warehouse_location_management.isoft_location_manager.doctype.location_stock.location_stock import (
		location_balances,
	)

	if not frappe.has_permission(doctype, "write", doc=name):
		frappe.throw(_("Not permitted."), frappe.PermissionError)
	doc = frappe.get_doc(doctype, name)
	if not is_available(doc):
		return {"rows": [], "warehouses": []}

	rows = [r for r in _rows_of(doc) if is_warehouse_enabled(r.get("warehouse"))]
	warehouses = sorted({r.warehouse for r in rows})

	# one read per warehouse for the shelves, one for what they already hold
	shelves, balances, receiving = {}, {}, {}
	for wh in warehouses:
		found = frappe.get_all(
			"Warehouse Location",
			filters={"warehouse": wh, "is_active": 1, "is_unassigned": 0},
			fields=["name", "location_code", "location_name", "pick_priority",
					"is_unassigned", "warehouse", "is_default_receiving"],
			limit_page_length=0,
		)
		shelves[wh] = sort_locations(found)
		receiving[wh] = next((l.name for l in found if l.is_default_receiving), None)
		balances[wh] = location_balances(wh, [r.item_code for r in rows if r.warehouse == wh])

	out = []
	for r in rows:
		wh = r.warehouse
		held = (balances.get(wh) or {}).get(r.item_code) or {}
		# the fullest shelf that already keeps this item, if any
		keeps = sorted(
			[(loc, qty) for loc, qty in held.items() if flt(qty) > 0.000001],
			key=lambda x: -flt(x[1]),
		)
		chosen, reason = r.get(TARGET_FIELD), None
		if chosen:
			reason = _("already chosen on this line")
		elif keeps:
			chosen = keeps[0][0]
			reason = (
				_("this shelf already keeps it")
				if len(keeps) == 1
				else _("the fullest of the {0} shelves that keep it").format(len(keeps))
			)
		elif receiving.get(wh):
			chosen = receiving[wh]
			reason = _("the warehouse's receiving bay")
		else:
			reason = _("nowhere keeps it yet — it will stay unassigned")

		out.append({
			"idx": r.idx,
			"name": r.name,
			"item_code": r.item_code,
			"item_name": r.item_name,
			"qty": flt(r.get("stock_qty") or r.get("qty")),
			"uom": r.get("stock_uom") or r.get("uom"),
			"warehouse": wh,
			"current": r.get(TARGET_FIELD),
			"suggestion": chosen,
			"reason": reason,
			"held": {loc: flt(q) for loc, q in held.items() if flt(q) > 0.000001},
		})

	return {
		"rows": out,
		"warehouses": warehouses,
		"shelves": {
			wh: [
				{
					"location": l.name,
					"label": l.location_name or l.location_code,
					"code": l.location_code,
					"receiving": 1 if l.is_default_receiving else 0,
				}
				for l in shelves[wh]
			]
			for wh in warehouses
		},
	}
