// Isoft Location Manager on Purchase Receipt and Purchase Invoice.
//
// Goods arriving get an optional put-away location, and it is always chosen by hand.
// Where something goes is a decision somebody makes standing at the shelf — guessing at
// it would put stock on a location nobody visited. So the field starts empty and stays
// empty until it is filled in, and a line left blank simply means the goods are in the
// warehouse and not yet on a location: unassigned stock. A purchase is never refused
// over a shelf.
//
// A return sends goods back to the supplier. That takes stock *out*, so it is resolved
// and checked like any other outbound line, on the server.

// Never begin a statement with `[` or `(` in a doctype script. These files are
// *concatenated* onto whatever erpnext already contributes for the doctype, and
// erpnext's purchase_invoice.js ends `})` with no semicolon — so a leading bracket is
// glued on as a property access on it, and the form dies before it renders.
const IP_PURCHASE_DOCTYPES = ['Purchase Receipt', 'Purchase Invoice'];

IP_PURCHASE_DOCTYPES.forEach(function (dt) {
	frappe.ui.form.on(dt, {
		setup: function (frm) {
			frm.set_query('custom_to_location', 'items', ip_purchase_query(
				(doc, cdt, cdn) => {
					const row = locals[cdt][cdn] || {};
					return { warehouse: row.warehouse, item_code: row.item_code, direction: 'in' };
				}));
		},

		// ERPNext assigns this list outright in its own onload, and on a first page load
		// that lands after every refresh handler — so the exemption is re-applied here,
		// which runs after both, and in refresh for every render after that.
		onload_post_render: function (frm) {
			isoft_warehouse_location_management.allow_mirror_cancel(frm);
		},

		refresh: function (frm) {
			isoft_warehouse_location_management.allow_mirror_cancel(frm);
			if (!window.isoft_warehouse_location_management || !isoft_warehouse_location_management.toggle_grid_locations) return;
			// with arrivals barred from being placed, the column would only mislead
			if (typeof isoft_warehouse_location_management.status !== 'function'
				|| typeof isoft_warehouse_location_management.set_grid_fields_hidden !== 'function') return;
			isoft_warehouse_location_management.status().then(function (s) {
				isoft_warehouse_location_management.set_grid_fields_hidden(frm, 'items', ['custom_to_location'],
					!(s.enabled && s.purchase && s.location_on_in));
			});
			ip_mount_putaway(frm);
		},
	});
});

// A set_query that degrades instead of throwing.
//
// location_control.js ships in app_include_js and is cached by the browser against a
// build version. If a stale copy is in play, calling a helper it does not have would
// throw inside setup and take the whole form down with it — an app that adds a field
// must never be able to break the document it is added to.
function ip_purchase_query(get_ctx) {
	if (window.isoft_warehouse_location_management && typeof isoft_warehouse_location_management.location_query === 'function') {
		return isoft_warehouse_location_management.location_query(get_ctx);
	}
	return function (doc, cdt, cdn) {
		const c = (get_ctx && get_ctx(doc, cdt, cdn)) || {};
		return { filters: { warehouse: c.warehouse || '__none__', is_active: 1 } };
	};
}

// "Suggest locations": the other end of the building from the picking sheet.
//
// A lorry has arrived and somebody has to say where each line goes. The app has always
// held that putting away is decided at the shelf by whoever is holding the goods, so
// this suggests and never decides: every line can be changed, nothing is written until
// Apply, and the document still has to be saved afterwards. Only on a saved draft —
// once it is submitted the goods have landed and moving them is the board's job.
function ip_mount_putaway(frm) {
	if (frm.is_new() || frm.doc.docstatus !== 0) return;
	const NS = 'isoft_warehouse_location_management.isoft_location_manager.putaway_plan.';
	frappe.call({ method: NS + 'available', args: { doctype: frm.doc.doctype, name: frm.doc.name } })
		.then((r) => {
			if (!r || !r.message || !r.message.available) return;
			frm.add_custom_button(__('Suggest locations'), () => ip_putaway_dialog(frm, NS));
		});
}

function ip_putaway_dialog(frm, NS) {
	const esc = frappe.utils.escape_html;
	frappe.call({ method: NS + 'plan', args: { doctype: frm.doc.doctype, name: frm.doc.name }, freeze: true })
		.then((r) => {
			const data = (r && r.message) || {};
			const rows = data.rows || [];
			if (!rows.length) {
				frappe.msgprint(__('No line here is going into a warehouse this app manages.'));
				return;
			}
			const many_wh = (data.warehouses || []).length > 1;
			const d = new frappe.ui.Dialog({
				title: __('Where to put these away'),
				size: 'large',
				fields: [{ fieldtype: 'HTML', fieldname: 'body' }],
				primary_action_label: __('Apply to the lines'),
				primary_action: () => {
					let filled = 0;
					d.$wrapper.find('.ip-pa-row').each(function () {
						const $tr = $(this);
						const child = String($tr.attr('data-row'));
						const value = $tr.find('.ip-pa-pick').val() || '';
						const row = (frm.doc.items || []).find((x) => x.name === child);
						if (!row) return;
                        if ((row.custom_to_location || '') === value) return;
						frappe.model.set_value(row.doctype, row.name, 'custom_to_location', value || null);
						filled += 1;
					});
					d.hide();
					frm.refresh_field('items');
					frappe.show_alert({
						message: filled
							? __('{0} line(s) filled in — save the receipt to keep it', [filled])
							: __('Nothing changed'),
						indicator: filled ? 'green' : 'blue',
					}, 6);
				},
			});

			const option = (sh, row) => {
				const held = (row.held || {})[sh.location];
				const bits = [sh.label];
				if (held) bits.push(__('holds {0}', [format_number(held)]));
				else if (sh.receiving) bits.push(__('receiving bay'));
				return `<option value="${esc(sh.location)}"${
					sh.location === (row.suggestion || '') ? ' selected' : ''}>${esc(bits.join(' · '))}</option>`;
			};

			d.get_field('body').$wrapper.html(`
				<div class="ip-pa-note">${esc(__(
					'Each line is suggested the shelf that already keeps that item. Change any of them; '
					+ 'nothing is written until you apply, and nothing moves until the document is submitted.'))}</div>
				<div class="ip-pa-wrap">
				<table class="ip-table ip-pa-table"><thead><tr>
					<th>${esc(__('Item'))}</th>
					<th class="ip-pa-num">${esc(__('Arriving'))}</th>
					${many_wh ? `<th>${esc(__('Warehouse'))}</th>` : ''}
					<th>${esc(__('Put away in'))}</th>
				</tr></thead><tbody>
				${rows.map((row) => `
					<tr class="ip-pa-row" data-row="${esc(row.name)}">
						<td>
							<div class="ip-ti-code">${esc(row.item_code)}</div>
							<div class="ip-ti-name">${esc(row.item_name || '')}</div>
						</td>
						<td class="ip-pa-num">${format_number(row.qty)}
							<span class="ip-pa-uom">${esc(row.uom || '')}</span></td>
						${many_wh ? `<td class="ip-muted">${esc(row.warehouse)}</td>` : ''}
						<td>
							<span class="ip-sel"><select class="ip-input ip-pa-pick">
								<option value="">${esc(__('Leave it unassigned'))}</option>
								${(data.shelves[row.warehouse] || []).map((sh) => option(sh, row)).join('')}
							</select><i class="fa fa-angle-down"></i></span>
							<div class="ip-pa-why">${esc(row.reason || '')}</div>
						</td>
					</tr>`).join('')}
				</tbody></table></div>`);

			// changing a line by hand means the reason no longer describes it
			d.$wrapper.on('change', '.ip-pa-pick', (e) => {
				$(e.currentTarget).closest('.ip-pa-row').find('.ip-pa-why')
					.text(e.target.value ? __('chosen by you') : __('left unassigned'));
			});
			d.show();
		});
}
