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

// The put-away sheet: the picking sheet's opposite number, for goods coming in.
//
// A lorry has arrived and somebody has to carry the boxes to the right racks. The app
// has always held that putting away is decided at the shelf by whoever is holding the
// goods, so this suggests and never decides — and it writes nothing at all, on the
// document or anywhere else. It is a page to print and carry: what arrived, how much,
// and which shelf it belongs on. Where it actually ended up is recorded afterwards, on
// the receipt's own location column or on the board.
function ip_mount_putaway(frm) {
	// Draft or submitted, both have goods to carry to the racks — and submitted is when
	// somebody usually is. The sheet writes nothing, so a filed document forbids it
	// nothing. A cancelled one has nothing arriving, and an unsaved one has no name to
	// ask about yet.
	if (frm.is_new() || frm.doc.docstatus === 2) return;
	const NS = 'isoft_warehouse_location_management.isoft_location_manager.putaway_plan.';
	frappe.call({ method: NS + 'available', args: { doctype: frm.doc.doctype, name: frm.doc.name } })
		.then((r) => {
			if (!r || !r.message || !r.message.available) return;
			frm.add_custom_button(__('Put-away sheet'), () => ip_putaway_dialog(frm, NS));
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
				title: __('Put-away sheet'),
				size: 'large',
				fields: [{ fieldtype: 'HTML', fieldname: 'body' }],
				primary_action_label: __('Print'),
				primary_action: () => {
					const choices = {};
					d.$wrapper.find('.ip-pa-row').each(function () {
						const $tr = $(this);
						choices[String($tr.attr('data-row'))] = $tr.find('.ip-pa-find').attr('data-value') || '';
					});
					frappe.call({
						method: NS + 'sheet',
						args: { doctype: frm.doc.doctype, name: frm.doc.name, choices: JSON.stringify(choices) },
						freeze: true,
					}).then((res) => {
						const html = res && res.message && res.message.html;
						if (!html) return;
						d.hide();
						ip_print_html(html);
					});
				},
			});

			// What each shelf is called in the list, and why it is worth choosing.
			const label_of = (row, loc) => {
				if (!loc) return __('Leave it unassigned');
				const sh = (data.shelves[row.warehouse] || []).find((x) => x.location === loc);
				return sh ? sh.label : loc;
			};
			const hint_of = (row, sh) => {
				const held = (row.held || {})[sh.location];
				if (held) return __('holds {0}', [format_number(held)]);
				if (sh.receiving) return __('receiving bay');
				return sh.code && sh.code !== sh.label ? sh.code : '';
			};

			d.get_field('body').$wrapper.html(`
				<div class="ip-pa-note">${esc(__(
					'Each line is suggested the shelf that already keeps that item. Change any of them, '
					+ 'then print the sheet to carry to the racks — nothing here is written to the document.'))}</div>
				<div class="ip-pa-wrap">
				<table class="ip-table ip-pa-table"><thead><tr>
					<th>${esc(__('Item'))}</th>
					<th class="ip-pa-num">${esc(__('Arriving'))}</th>
					${many_wh ? `<th>${esc(__('Warehouse'))}</th>` : ''}
					<th>${esc(__('Put away in'))}</th>
				</tr></thead><tbody>
				${rows.map((row) => `
					<tr class="ip-pa-row" data-row="${esc(row.name)}" data-wh="${esc(row.warehouse)}">
						<td>
							<div class="ip-ti-code">${esc(row.item_code)}</div>
							<div class="ip-ti-name">${esc(row.item_name || '')}</div>
						</td>
						<td class="ip-pa-num">${format_number(row.qty)}
							<span class="ip-pa-uom">${esc(row.uom || '')}</span></td>
						${many_wh ? `<td class="ip-muted">${esc(row.warehouse)}</td>` : ''}
						<td>
							<div class="ip-search ip-pa-box"><i class="fa fa-map-marker"></i>
								<input class="ip-input ip-pa-find" autocomplete="off"
									data-value="${esc(row.suggestion || '')}"
									placeholder="${esc(__('Search a shelf…'))}"
									value="${esc(label_of(row, row.suggestion))}"></div>
							<div class="ip-pa-why">${esc(row.reason || '')}</div>
						</td>
					</tr>`).join('')}
				</tbody></table></div>`);

			// A warehouse can have a hundred shelves, so the choice is searched rather
			// than scrolled. One list for the whole table, parked on the dialog and
			// placed under whichever box has the cursor: a list inside the rows would be
			// clipped by the scroller they sit in.
			const $pop = $('<div class="ip-pa-pop" hidden></div>').appendTo(d.$wrapper);
			let $open = null;

			// Half-typed text that was never chosen is not a choice, so the box goes back
			// to naming what it actually holds. It is restored by box, not by whichever
			// one the list happens to belong to now — leaving one for the next one would
			// otherwise strand the words in the first.
			const restore = ($input) => {
				const $row = $input.closest('.ip-pa-row');
				$input.val(label_of(rows.find((x) => x.name === $row.attr('data-row')),
					$input.attr('data-value') || ''));
			};
			const shut = () => {
				$pop.prop('hidden', true).empty();
				$open = null;
			};

			const paint = ($input, term) => {
				// moving to another box is leaving this one: whatever was half-typed in it
				// was never a choice, so it goes back to naming what it holds
				if ($open && $open[0] !== $input[0]) restore($open);
				const $row = $input.closest('.ip-pa-row');
				const row = rows.find((x) => x.name === $row.attr('data-row'));
				const q = (term || '').trim().toLowerCase();
				const match = (sh) => !q
					|| (sh.label || '').toLowerCase().indexOf(q) !== -1
					|| (sh.code || '').toLowerCase().indexOf(q) !== -1
					|| (sh.location || '').toLowerCase().indexOf(q) !== -1;
				const shelves = (data.shelves[row.warehouse] || []).filter(match);
				const chosen = $input.attr('data-value') || '';
				const loose = !q || __('Leave it unassigned').toLowerCase().indexOf(q) !== -1;
				$pop.html(`
					${loose ? `<button type="button" class="ip-pa-opt${chosen ? '' : ' on'}" data-loc="">
						<span>${esc(__('Leave it unassigned'))}</span></button>` : ''}
					${shelves.map((sh) => `
						<button type="button" class="ip-pa-opt${sh.location === chosen ? ' on' : ''}"
							data-loc="${esc(sh.location)}">
							<span>${esc(sh.label)}</span>
							<small>${esc(hint_of(row, sh))}</small></button>`).join('')}
					${!shelves.length && !loose
						? `<div class="ip-pa-none">${esc(__('No shelf here matches that.'))}</div>` : ''}`);
				const r = $input[0].getBoundingClientRect();
				const below = window.innerHeight - r.bottom;
				$pop.prop('hidden', false).css({
					left: Math.round(r.left) + 'px',
					width: Math.round(r.width) + 'px',
					top: below > 220 ? Math.round(r.bottom + 4) + 'px' : '',
					bottom: below > 220 ? '' : Math.round(window.innerHeight - r.top + 4) + 'px',
				});
				$open = $input;
			};

			// bound on the boxes themselves: focus does not bubble, and a delegated
			// handler for it is the kind of thing that works until the day it does not
			const $finds = d.$wrapper.find('.ip-pa-find');
			// click as well as focus: the dialog focuses the first box as it opens, and a
			// click on an already-focused box fires no focus event at all
			// Coming to the box shows everything it could be, not the one word already in
			// it: the text is the name of the current choice, and filtering by it would
			// offer that choice alone. Selecting it means the first keystroke replaces it.
			$finds.on('focus click', (e) => {
				e.currentTarget.select();
				paint($(e.currentTarget), '');
			});
			$finds.on('input', (e) => paint($(e.currentTarget), e.target.value));
			$finds.on('keydown', (e) => {
				if (e.key === 'Escape') { restore($(e.currentTarget)); shut(); return; }
				if (e.key !== 'Enter') return;
				e.preventDefault();
				const $first = $pop.find('.ip-pa-opt').first();
				if ($first.length) $first.trigger('mousedown');
			});
			// mousedown, not click: blur would close the list before the click landed
			$pop.on('mousedown', '.ip-pa-opt', (e) => {
				e.preventDefault();
				const loc = String($(e.currentTarget).attr('data-loc') || '');
				const $input = $open;
				if (!$input) return;
				const $row = $input.closest('.ip-pa-row');
				const row = rows.find((x) => x.name === $row.attr('data-row'));
				$input.attr('data-value', loc).val(label_of(row, loc));
				$row.find('.ip-pa-why').text(loc ? __('chosen by you') : __('left unassigned'));
				shut();
				$input.focus();
				$pop.prop('hidden', true);
			});
			// A pointer landing anywhere else is what closes it. Not blur: a focus event
			// is a promise about where the cursor went, and inside a modal with its own
			// focus handling it is a promise that does not always arrive — this is the
			// same gesture seen directly, and it cannot be missed.
			$(document).on('mousedown.ippa', (e) => {
				if (!$open) return;
				if ($(e.target).closest('.ip-pa-pop').length) return;
				if ($open[0] === e.target) return;
				restore($open);
				shut();
			});
			// the rows scroll under a list that does not, so it goes rather than lying
			d.$wrapper.find('.ip-pa-wrap').on('scroll', () => { if ($open) { restore($open); shut(); } });
			d.onhide = () => {
				if ($open) restore($open);
				shut();
				$(document).off('mousedown.ippa');
			};

			d.show();
		});
}

// Printing without a popup: a window opened from a callback is the thing browsers block,
// and a print that silently never happens is worse than no button. An iframe is part of
// this page, so nothing can refuse it.
function ip_print_html(html) {
	const frame = document.createElement('iframe');
	frame.setAttribute('aria-hidden', 'true');
	frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
	document.body.appendChild(frame);
	const doc = frame.contentWindow.document;
	doc.open();
	doc.write(html);
	doc.close();
	const go = () => {
		try {
			frame.contentWindow.focus();
			frame.contentWindow.print();
		} catch (e) {
			frappe.msgprint(__('The sheet could not be sent to the printer.'));
		}
		// long enough for the print dialog to have taken its copy of the page
		setTimeout(() => frame.remove(), 60000);
	};
	// images (the logo) must be in before it prints, or the first page comes out blank
	if (doc.readyState === 'complete') setTimeout(go, 150);
	else frame.onload = () => setTimeout(go, 150);
}
