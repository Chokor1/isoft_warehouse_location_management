# Copyright (c) 2026, ISOFT LDA
# For license information, please see license.txt

import frappe


def execute():
	"""Make browsers fetch this app's form scripts again.

	Desk caches a doctype's client scripts in the browser's localStorage keyed by
	DocType.modified and checks nothing else — so changing what a doctype_js file
	*contains* reaches nobody who has opened that doctype before, exactly as adding a
	new one does. Every doctype this app hooks gets its timestamp moved, which costs
	one reload each and is the only thing that invalidates the copy already there.
	"""
	hooked = frappe.get_hooks("doctype_js") or {}
	for doctype in hooked:
		if not frappe.db.exists("DocType", doctype):
			continue
		frappe.db.set_value(
			"DocType", doctype, "modified", frappe.utils.now(), update_modified=False
		)
		frappe.clear_cache(doctype=doctype)
