# Copyright (c) 2026, ISOFT LDA
# For license information, please see license.txt

import frappe


def execute():
	"""Make browsers fetch the Material Request form script again.

	Desk caches a doctype's client scripts in the browser's localStorage keyed by
	DocType.modified and checks nothing else, so newly hooking a doctype_js onto
	Material Request reaches nobody who has already opened one on that browser.
	"""
	if not frappe.db.exists("DocType", "Material Request"):
		return
	frappe.db.set_value(
		"DocType", "Material Request", "modified", frappe.utils.now(), update_modified=False
	)
	frappe.clear_cache(doctype="Material Request")
