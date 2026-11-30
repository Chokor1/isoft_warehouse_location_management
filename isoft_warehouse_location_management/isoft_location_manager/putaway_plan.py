# Copyright (c) 2026, ISOFT LDA
# Author: Abbass Chokor
# For license information, please see license.txt
#
# The put-away sheet: the piece of paper for goods coming *in*.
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
# Nothing here writes anything, on the document or anywhere else. The sheet is a
# reference to carry to the racks: what arrived, how much, and which shelf it belongs on.
# Where it actually ends up is recorded afterwards, on the receipt's own location column
# or on the board — this only tells the person holding the box where to walk.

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
	# A draft or a submitted receipt both have goods to put away: the sheet is printed,
	# never written, so there is nothing about it that a submitted document forbids. A
	# cancelled one has nothing arriving.
	if cint(doc.get("docstatus")) == 2:
		return False
	return any(is_warehouse_enabled(r.get("warehouse")) for r in _rows_of(doc))


@frappe.whitelist()
def available(doctype, name):
	"""Asked by the form before it offers the button."""
	if not frappe.has_permission(doctype, "read", doc=name):
		return {"available": False}
	return {"available": bool(is_available(frappe.get_doc(doctype, name)))}


@frappe.whitelist()
def sheet(doctype, name, choices=None):
	"""The plan as a page to print and carry.

	`choices` is {line: location} as the dialog left it — the suggestions with whatever
	the person changed. Nothing is written: the document is read, the page is built, and
	that is the whole of it.
	"""
	if not frappe.has_permission(doctype, "read", doc=name):
		frappe.throw(_("Not permitted."), frappe.PermissionError)
	doc = frappe.get_doc(doctype, name)
	picked = frappe.parse_json(choices) if isinstance(choices, str) else (choices or {})
	data = plan(doctype, name)

	esc = frappe.utils.escape_html
	labels = {}
	for wh, shelves in (data.get("shelves") or {}).items():
		for sh in shelves:
			labels[sh["location"]] = sh

	lines, total = [], 0.0
	for r in data["rows"]:
		loc = picked.get(r["name"], r["suggestion"]) if picked else r["suggestion"]
		sh = labels.get(loc) or {}
		total += flt(r["qty"])
		lines.append({
			"idx": r["idx"], "item_code": r["item_code"], "item_name": r["item_name"],
			"qty": flt(r["qty"]), "uom": r["uom"], "warehouse": r["warehouse"],
			"location": sh.get("label") or loc,
			"code": sh.get("code") if sh.get("code") != sh.get("label") else None,
			"loose": not loc,
		})

	company = doc.get("company")
	warehouses = sorted({l["warehouse"] for l in lines})
	rows_html = "".join(
		"""<tr>
			<td class="idx">{idx}</td>
			<td><div class="code">{item}</div>{name}</td>
			<td class="where">{where}{sub}</td>
			<td class="qty">{qty} <span class="uom">{uom}</span></td>
			<td class="tick"></td>
		</tr>""".format(
			idx=l["idx"],
			item=esc(l["item_code"]),
			name='<div class="sub">%s</div>' % esc(l["item_name"]) if l["item_name"] else "",
			where=('<span class="loose">%s</span>' % esc(_("not put away — leave it loose")))
			if l["loose"] else esc(l["location"]),
			sub='<div class="sub">%s</div>' % esc(l["code"]) if l["code"] else "",
			qty=frappe.format_value(l["qty"], {"fieldtype": "Float", "precision": 3}),
			uom=esc(l["uom"] or ""),
		)
		for l in lines
	)

	logo = frappe.db.get_value("Company", company, "company_logo") if company else None
	html = """<!doctype html><html><head><meta charset="utf-8"><title>{title}</title><style>
		@page {{ margin: 12mm; }}
		body {{ font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
			color: #16222c; font-size: 11px; margin: 0; }}
		.top {{ display: flex; justify-content: space-between; align-items: flex-start;
			border-bottom: 2px solid #16222c; padding-bottom: 10px; margin-bottom: 14px; }}
		.brand {{ display: flex; gap: 12px; align-items: center; }}
		.logo {{ height: 38px; }}
		.company {{ font-size: 15px; font-weight: 700; }}
		.kind {{ font-size: 12px; letter-spacing: .14em; text-transform: uppercase; color: #6b7a86; }}
		.note {{ margin-top: 3px; font-size: 10.5px; color: #b45309; }}
		.meta th {{ text-align: left; color: #6b7a86; font-weight: 600; padding: 2px 10px 2px 0; }}
		.meta td {{ font-weight: 700; padding: 2px 0; }}
		table.lines {{ width: 100%; border-collapse: collapse; margin-top: 4px; }}
		table.lines th {{ text-align: left; font-size: 10px; letter-spacing: .08em;
			text-transform: uppercase; color: #6b7a86; border-bottom: 1px solid #d8e0e6;
			padding: 0 6px 6px; }}
		table.lines td {{ padding: 7px 6px; border-bottom: 1px solid #eef2f5; vertical-align: top; }}
		.idx {{ width: 24px; color: #9aa7b1; }}
		.code {{ font-weight: 700; }}
		.sub {{ font-size: 10px; color: #6b7a86; }}
		.where {{ font-weight: 700; }}
		.loose {{ font-weight: 400; font-style: italic; color: #b45309; }}
		.qty {{ text-align: right; white-space: nowrap; font-weight: 700; }}
		.uom {{ font-weight: 400; color: #6b7a86; }}
		.tick {{ width: 26px; border-left: 1px solid #eef2f5; }}
		.tick:after {{ content: ""; display: block; width: 13px; height: 13px;
			border: 1px solid #b4c0c9; border-radius: 2px; margin: 1px auto; }}
		.foot {{ margin-top: 16px; display: flex; justify-content: space-between; align-items: flex-end; }}
		.sign {{ display: flex; gap: 28px; }}
		.sign div {{ width: 150px; border-top: 1px solid #b4c0c9; padding-top: 4px;
			text-align: center; font-size: 10px; color: #6b7a86; }}
		thead {{ display: table-header-group; }}
		tr {{ page-break-inside: avoid; }}
	</style></head><body>
		<div class="top">
			<div class="brand">
				{logo}
				<div>
					<div class="company">{company}</div>
					<div class="kind">{title}</div>
					<div class="note">{reference}</div>
				</div>
			</div>
			<table class="meta">
				<tr><th>{l_doc}</th><td>{docname}</td></tr>
				<tr><th>{l_date}</th><td>{date}</td></tr>
				{supplier}
				<tr><th>{l_wh}</th><td>{warehouses}</td></tr>
			</table>
		</div>
		<table class="lines"><thead><tr>
			<th class="idx">#</th><th>{l_item}</th><th>{l_where}</th>
			<th class="qty">{l_qty}</th><th></th>
		</tr></thead><tbody>{rows}</tbody></table>
		<div class="foot">
			<div>{l_lines}: <b>{n}</b> &nbsp; {l_total}: <b>{total}</b></div>
			<div class="sign"><div>{l_by}</div><div>{l_checked}</div></div>
		</div>
	</body></html>""".format(
		title=esc(_("Put-away Sheet")),
		reference=esc(_("Suggested shelves — where these are put away is recorded on the document")),
		logo='<img src="%s" class="logo">' % esc(logo) if logo else "",
		company=esc(company or ""),
		l_doc=esc(_("Document")), docname=esc(name),
		l_date=esc(_("Date")),
		date=frappe.format_value(doc.get("posting_date") or frappe.utils.nowdate(), {"fieldtype": "Date"}),
		supplier=("<tr><th>%s</th><td>%s</td></tr>" % (
			esc(_("Supplier")), esc(doc.get("supplier_name") or doc.get("supplier"))))
		if doc.get("supplier") else "",
		l_wh=esc(_("Warehouse")), warehouses=esc(", ".join(warehouses)),
		l_item=esc(_("Item")), l_where=esc(_("Put away in")), l_qty=esc(_("Qty")),
		rows=rows_html,
		l_lines=esc(_("Lines")), n=len(lines),
		l_total=esc(_("Total quantity")),
		total=frappe.format_value(total, {"fieldtype": "Float", "precision": 3}),
		l_by=esc(_("Put away by")), l_checked=esc(_("Checked by")),
	)
	return {"html": html}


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
