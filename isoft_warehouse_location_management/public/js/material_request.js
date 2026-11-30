// Copyright (c) 2026, ISOFT LDA
// Author: Abbass Chokor
// For license information, please see license.txt

// The Picking Sheet on a Material Request.
//
// A request is somebody asking for stock, not stock moving: this app writes nothing on
// it, reads nothing off it afterwards, and no location balance changes because of it.
// What it gives the request is the piece of paper — what to fetch, how much, and from
// which shelf — because the fetching usually happens before anyone makes the Stock
// Entry, and that entry is what settles the locations and moves the balances.

frappe.ui.form.on('Material Request', {
	refresh(frm) {
		if (!window.isoft_warehouse_location_management) return;
		if (isoft_warehouse_location_management.mount_picking_sheet) {
			isoft_warehouse_location_management.mount_picking_sheet(frm);
		}
	},
});
