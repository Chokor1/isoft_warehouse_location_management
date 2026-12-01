# Copyright (c) 2026, ISOFT LDA
# For license information, please see license.txt

import frappe


def execute():
	"""Leave the movement ledger to System Manager.

	Every one of these is written by the app on somebody's behalf — a sale, a receipt,
	a transfer, a count, a card dragged across the board — and all of those paths write
	with permissions ignored, because the person is filing the document they are looking
	at, not one of these. So nobody needs rights here to work; the records are kept to
	be audited, and auditing is a System Manager's job.

	The doctype's own JSON no longer grants Location Manager, but a site that has ever
	opened Role Permission Manager for this doctype keeps its own copy in Custom DocPerm
	and ignores the JSON — so both are cleared here.
	"""
	for doctype in ("DocPerm", "Custom DocPerm"):
		if not frappe.db.exists("DocType", doctype):
			continue
		stale = frappe.get_all(
			doctype,
			filters={"parent": "Location Stock Movement", "role": ["!=", "System Manager"]},
			pluck="name",
		)
		for name in stale:
			frappe.delete_doc(doctype, name, force=True, ignore_permissions=True)
	frappe.clear_cache(doctype="Location Stock Movement")
