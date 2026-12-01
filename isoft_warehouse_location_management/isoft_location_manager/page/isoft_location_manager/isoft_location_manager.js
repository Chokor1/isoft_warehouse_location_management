// Copyright (c) 2026, ISOFT LDA
// Author: Abbass Chokor
// For license information, please see license.txt
// Isoft Location Manager — custom SPA: Dashboard, Warehouse Explorer, Requests Manager.

frappe.provide('isoft_warehouse_location_management');

// "All" of the loose stock, expressed as a page size so the paging stays one path.
// On the namespace rather than a bare const: desk scripts share one scope, and a stray
// top-level declaration that collides takes the whole bundle down with it.
isoft_warehouse_location_management.ALL_LOOSE = 100000;

isoft_warehouse_location_management.THEMES = {
	Blue: { p: '#2563eb', d: '#1e40af', a: '#3b82f6' },
	Green: { p: '#059669', d: '#047857', a: '#10b981' },
	Purple: { p: '#7c3aed', d: '#5b21b6', a: '#8b5cf6' },
	Orange: { p: '#ea580c', d: '#c2410c', a: '#f97316' },
	Slate: { p: '#475569', d: '#334155', a: '#64748b' },
	Dark: { p: '#0f172a', d: '#020617', a: '#334155' },
};

// Hide the Frappe desk chrome (top navbar + page head) while on this page, like Isoft
// Insights, so it renders as a standalone app. Restored automatically when leaving.
// Each screen has its own route, so a refresh comes back to the screen you were on and
// the browser's own Back button walks between them. The slugs read as addresses rather
// than as the internal view names.
isoft_warehouse_location_management.VIEW_ROUTES = {
	dashboard: 'dashboard',
	warehouse: 'locations',
	inventory: 'inventory',
	transfer: 'import-export',
	settings: 'settings',
};
isoft_warehouse_location_management.ROUTE_VIEWS = (function () {
	const back = {};
	Object.keys(isoft_warehouse_location_management.VIEW_ROUTES).forEach((view) => {
		back[isoft_warehouse_location_management.VIEW_ROUTES[view]] = view;
	});
	return back;
})();

isoft_warehouse_location_management.CHROME = 'header.navbar, .navbar.sticky-top, .navbar.navbar-default.navbar-fixed-top, .navbar-expand-lg, .page-head';
isoft_warehouse_location_management.apply_chrome = function () {
	const route = (frappe.get_route_str && frappe.get_route_str()) || '';
	const standalone = route.indexOf('isoft-location-manager') !== -1;
	const $chrome = $(isoft_warehouse_location_management.CHROME);
	if (standalone) {
		$chrome.hide();
		$('.layout-main-location-wrapper').css('margin-top', '0');
		$('.page-container').css('padding-top', '0');
		// The sidebar and the room the page leaves for it both hang off this class.
		$('body').addClass('ip-standalone')
			.toggleClass('ip-sb-collapsed', localStorage.getItem('ip_sidebar_collapsed') === '1');
	} else {
		$chrome.show();
		$('.layout-main-location-wrapper').css('margin-top', '');
		$('.page-container').css('padding-top', '');
		$('body').removeClass('ip-standalone ip-sb-collapsed');
	}
};

frappe.pages['isoft-location-manager'].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({ parent: wrapper, title: 'Isoft Location Manager', single_column: true });
	$(wrapper).find('.page-body').addClass('full-width');
	frappe.pages['isoft-location-manager'].app = new isoft_warehouse_location_management.App(page);
	isoft_warehouse_location_management.apply_chrome();
	[100, 400, 900].forEach((t) => setTimeout(isoft_warehouse_location_management.apply_chrome, t));
	if (!isoft_warehouse_location_management._chrome_bound) {
		isoft_warehouse_location_management._chrome_bound = true;
		$(window).on('hashchange', isoft_warehouse_location_management.apply_chrome);
		// Routes set from code (frappe.set_route, links inside the desk) do not fire
		// hashchange, so follow the router too: leaving must always give the desk back
		// its navbar and its full width.
		if (frappe.router && frappe.router.on) {
			frappe.router.on('change', isoft_warehouse_location_management.apply_chrome);
		}
	}
};

frappe.pages['isoft-location-manager'].on_page_show = function () {
	isoft_warehouse_location_management.apply_chrome();
	const app = frappe.pages['isoft-location-manager'].app;
	if (app && app.ready) app.show(app.route_view(), { from_route: true });
};

// The desk's own Back and Forward, and any link into a particular screen, arrive as a
// router change rather than as a page load.
if (!isoft_warehouse_location_management._route_bound && frappe.router && frappe.router.on) {
	isoft_warehouse_location_management._route_bound = true;
	frappe.router.on('change', () => {
		const app = frappe.pages['isoft-location-manager'].app;
		const route = (frappe.get_route && frappe.get_route()) || [];
		if (!app || !app.ready || app._routing || route[0] !== 'isoft-location-manager') return;
		const view = app.route_view();
		if (view !== app.current) app.show(view, { from_route: true });
	});
}

frappe.pages['isoft-location-manager'].on_page_hide = function () {
	$(isoft_warehouse_location_management.CHROME).show();
	$('.layout-main-location-wrapper').css('margin-top', '');
	$('.page-container').css('padding-top', '');
	$('body').removeClass('ip-standalone ip-sb-collapsed');
};

isoft_warehouse_location_management.App = class {
	constructor(page) {
		this.page = page;
		this.ready = false;
		this.current = 'dashboard';
		this.ctx = {};
		this.scope = localStorage.getItem('ip_scope') || '';
		this.whMode = 'explorer';
		// both start off, and each user's last answer is remembered for them
		this.hideEmptyLoc = this.recall('hide_empty_loc');
		this.hideEmptyZone = this.recall('hide_empty_zone');
		this.$body = $('<div class="ip-root"></div>').appendTo(page.main);
		this.boot();
	}

	api(method, args) {
		return frappe
			.call({ method: 'isoft_warehouse_location_management.isoft_location_manager.page.isoft_location_manager.isoft_location_manager.' + method, args: args || {} })
			.then((r) => r.message);
	}

	boot() {
		this.api('get_context').then((ctx) => {
			this.ctx = ctx || {};
			this.warehouses = ctx.warehouses || [];
			this.wmap = {};
			this.warehouses.forEach((w) => (this.wmap[w.name] = w));
			this.apply_theme();
			this.render_shell();
			this.ready = true;
			// A bare /app/isoft-location-manager names no screen. Open the dashboard and put
			// it in the address bar, so every screen has an address a refresh can return to.
			const asked = (frappe.get_route() || [])[1];
			this.show(this.route_view(), { from_route: !!asked });
		});
	}

	apply_theme() {
		// One accent, tuned per mode as in Isoft Invenza; light/dark itself comes from
		// Frappe's own theme (data-theme on <html>), and a switch made while the page is
		// open is followed.
		const set = () => {
			const dark = document.documentElement.getAttribute('data-theme') === 'dark';
			const t = dark
				? { p: '#3b82f6', d: '#2563eb', a: '#60a5fa' }
				: isoft_warehouse_location_management.THEMES.Blue;
			const r = document.documentElement;
			r.style.setProperty('--ip-primary', t.p);
			r.style.setProperty('--ip-primary-dark', t.d);
			r.style.setProperty('--ip-accent', t.a);
		};
		set();
		if (!isoft_warehouse_location_management._theme_observer && window.MutationObserver) {
			isoft_warehouse_location_management._theme_observer = new MutationObserver(set);
			isoft_warehouse_location_management._theme_observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
		}
	}

	// ------------------------------------------------------------------ shell
	wh_depth(name) {
		let depth = 0, cur = this.wmap[name];
		while (cur && cur.parent_warehouse && this.wmap[cur.parent_warehouse]) {
			depth++; cur = this.wmap[cur.parent_warehouse];
		}
		return depth;
	}

	warehouse_options(selected, all_label) {
		let html = `<option value="">${frappe.utils.escape_html(all_label || 'All my warehouses')}</option>`;
		this.warehouses.forEach((w) => {
			const pad = '&nbsp;&nbsp;'.repeat(this.wh_depth(w.name));
			const tag = w.is_group ? ' •' : '';
			html += `<option value="${frappe.utils.escape_html(w.name)}" ${w.name === selected ? 'selected' : ''}>${pad}${frappe.utils.escape_html(w.warehouse_name || w.name)}${tag}</option>`;
		});
		return html;
	}

	render_shell() {
		// Icons carry Invenza's meaning colours: analysis teal, the locations themselves
		// brand blue, stock movement amber, data in and out violet, settings muted.
		const tabs = [
			{ key: 'dashboard', label: 'Dashboard', icon: 'fa-tachometer', tone: 'ip-i-perf' },
			{ key: 'warehouse', label: 'Locations', icon: 'fa-th-large', tone: 'ip-i-item' },
		];
		// The ledger is not here. Every movement it lists is a consequence of a document
		// somebody already has in front of them, and the records are kept for auditing
		// rather than for working from — so they live where auditing is done, in the
		// Location Stock Movement list, which only a System Manager can open.

		// counting posts stock corrections and importing creates locations: both are a
		// manager's work, so an operator is not shown either
		if (this.ctx.can_manage) {
			tabs.push({ key: 'inventory', label: 'Location Inventory', icon: 'fa-check-square-o', tone: 'ip-i-stock' });
			tabs.push({ key: 'transfer', label: 'Import / Export', icon: 'fa-exchange', tone: 'ip-i-buy' });
		}
		if (this.ctx.is_admin) tabs.push({ key: 'settings', label: 'Settings', icon: 'fa-cog', tone: 'ip-i-muted' });
		const esc = frappe.utils.escape_html;
		const tabs_html = tabs
			.map((t) => `<button class="ip-tab" data-view="${t.key}" title="${esc(__(t.label))}"><i class="fa ${t.icon} ${t.tone}"></i><span>${esc(__(t.label))}</span></button>`)
			.join('');

		// A left sidebar, as in Isoft Invenza. The tabs and the scope selector keep their
		// classes, so show(), set_active() and the scope handler work exactly as before.
		this.$body.html(`
			<aside class="ip-sidebar">
				<div class="ip-brand">
					<div class="ip-brand-logo">${this.logo_svg()}</div>
					<div class="ip-brand-text"><div class="ip-brand-title">Isoft Location Manager</div>
					<div class="ip-brand-sub">Warehouse Preparation</div></div>
				</div>
				<nav class="ip-nav">
					${tabs_html}
					<div class="ip-nav-sep"></div>
					<button type="button" class="ip-sb-toggle" title="${esc(__('Collapse sidebar'))}"><i class="fa fa-angle-double-left"></i><span>${esc(__('Collapse'))}</span></button>
				</nav>
				<div class="ip-sb-foot">
					<div class="ip-scope" title="${esc(__('Warehouse'))}">
						<i class="fa fa-filter"></i>
						<select class="ip-input ip-scope-select">${this.warehouse_options(this.scope)}</select>
					</div>
				</div>
			</aside>
			<div class="ip-content"></div>`);

		this.$content = this.$body.find('.ip-content');
		this.$body.find('.ip-tab').on('click', (e) => this.show($(e.currentTarget).data('view')));
		this.$body.find('.ip-scope-select').on('change', (e) => {
			this.scope = e.target.value;
			localStorage.setItem('ip_scope', this.scope);
			this.show(this.current);
		});
		this.$body.find('.ip-sb-toggle').on('click', () => {
			this.set_sidebar_collapsed(!$('body').hasClass('ip-sb-collapsed'));
		});
		// On the icon rail the scope is only an icon: clicking it opens the sidebar.
		this.$body.find('.ip-scope').on('click', () => {
			if ($('body').hasClass('ip-sb-collapsed')) this.set_sidebar_collapsed(false);
		});
		this.set_sidebar_collapsed(localStorage.getItem('ip_sidebar_collapsed') === '1', true);
	}

	// Collapse to an icon rail and remember it, as Invenza does. The unassigned dock
	// aligns itself to the page on resize, so it is told once now and again after the
	// width transition has settled.
	set_sidebar_collapsed(collapsed, silent) {
		$('body').toggleClass('ip-sb-collapsed', !!collapsed);
		if (!silent) localStorage.setItem('ip_sidebar_collapsed', collapsed ? '1' : '0');
		const $t = this.$body.find('.ip-sb-toggle');
		$t.attr('title', collapsed ? __('Expand sidebar') : __('Collapse sidebar'));
		$t.find('i').attr('class', 'fa ' + (collapsed ? 'fa-angle-double-right' : 'fa-angle-double-left'));
		$t.find('span').text(collapsed ? __('Expand') : __('Collapse'));
		if (!silent) {
			$(window).trigger('resize');
			setTimeout(() => $(window).trigger('resize'), 220);
		}
	}

	logo_svg() {
		return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
			<circle cx="6" cy="4.5" r="2.3"/><path d="M6 6.8 V13"/><path d="M6 13 L4.2 18.5 M6 13 L7.8 18.5"/>
			<path d="M6 8.4 L10.5 9.2 M6 10.6 L10.5 13.4"/><rect x="10.5" y="8.5" width="7" height="6.6" rx="1"/><path d="M10.5 11.8 H17.5"/></svg>`;
	}

	set_active() {
		this.$body.find('.ip-tab').removeClass('active');
		this.$body.find(`.ip-tab[data-view="${this.current}"]`).addClass('active');
		// scope selector is relevant on dashboard/warehouse/requests, not settings
		this.$body.find('.ip-scope').toggle(this.current !== 'settings');
	}

	// Which screen the address bar is asking for.
	route_view() {
		const route = (frappe.get_route && frappe.get_route()) || [];
		return isoft_warehouse_location_management.ROUTE_VIEWS[route[1]] || 'dashboard';
	}

	// Put the screen in the address bar, without answering our own change event.
	sync_route(view) {
		const slug = isoft_warehouse_location_management.VIEW_ROUTES[view];
		if (!slug) return;
		const route = (frappe.get_route && frappe.get_route()) || [];
		if (route[0] !== 'isoft-location-manager' || route[1] === slug) return;
		this._routing = true;
		frappe.set_route('isoft-location-manager', slug);
		setTimeout(() => { this._routing = false; }, 0);
	}

	show(view, opts) {
		this.current = view;
		if (!(opts || {}).from_route) this.sync_route(view);
		this.set_active();
		// the dock is mounted on the body so it can pin to the viewport — that means it
		// has to be taken down deliberately when the view changes
		this.teardown_dock();
		this.teardown_explorer_fit();
		if (view !== 'warehouse') this.selection = null;
		this.$content.html('<div class="ip-loading"><div class="ip-spin"></div></div>');
		if (view === 'dashboard') this.dashMode === 'check' ? this.render_check_panel() : this.render_dashboard();
		else if (view === 'warehouse') this.render_warehouse();
		// 'ledger' is no longer a screen here; an old bookmark lands on the dashboard
		else if (view === 'inventory') this.render_inventory();
		else if (view === 'transfer') this.render_transfer();
		else if (view === 'settings') this.render_settings();
	}

	// ------------------------------------------------------------------ DASHBOARD
	render_dashboard() {
		if (this.dashMode === 'check') return this.render_check_panel();
		const esc = frappe.utils.escape_html;
		this.$content.html('<div class="ip-loading"><div class="ip-spin"></div></div>');

		this.api('get_dashboard_stats', { warehouse: this.scope }).then((d) => {
			const pct = Math.round(d.coverage);

			this.$content.html(`
				<div class="ip-location-title">Put away ${this.scope_label()}</div>

				<div class="ip-card ip-fade ip-cover" style="--i:0">
					<div class="ip-cover-head">
						<div>
							<div class="ip-cover-pct">${pct}<span>%</span></div>
							<div class="ip-cover-cap">${esc(__('of the units here are on a location'))}</div>
						</div>
						<div class="ip-cover-nums">
							<div><label>${esc(__('On a location'))}</label>
								<b>${format_number(d.units_shelved)}</b></div>
							<div><label>${esc(__('Still loose'))}</label>
								<b class="loose">${format_number(d.units_loose)}</b></div>
						</div>
					</div>
					<div class="ip-cover-bar">
						<span class="ip-seg-fill done" style="width:${pct}%"></span>
						<span class="ip-seg-fill todo" style="width:${100 - pct}%"></span>
					</div>
					<div class="ip-cover-legend">
						<span><i class="dot done"></i>${esc(__('{0} items fully put away', [d.items_shelved]))}</span>
						<span><i class="dot part"></i>${esc(__('{0} partly', [d.items_partial]))}</span>
						<span><i class="dot todo"></i>${esc(__('{0} not at all', [d.items_loose]))}</span>
					</div>
				</div>

				<div class="ip-kpis">
					${this.tile('fa-map-marker', d.locations, __('locations'),
						d.locations_empty ? __('{0} empty', [d.locations_empty]) : __('all holding stock'), 'blue')}
					${this.tile('fa-exchange', d.moves_7d, __('movements this week'),
						Object.entries(d.moves_by_type || {}).map((e) => e[0] + ' ' + e[1]).join(' · ') || __('nothing moved'), 'blue')}
					<div class="ip-kpi ip-kpi-${d.homeless_items ? 'amber' : 'green'} ip-fade ip-click" data-dock="1" style="--i:2">
						<div class="ip-kpi-icon"><i class="fa fa-home"></i></div>
						<div><div class="ip-kpi-value">${d.homeless_items}</div>
						<div class="ip-kpi-label">${esc(__('items with no declared location'))}</div>
						<div class="ip-kpi-sub">${esc(__('nothing says where they belong'))}</div></div>
					</div>
				</div>

				<div class="ip-dash-two">
					<div class="ip-card ip-fade" style="--i:4">
						<div class="ip-card-head"><h3>${esc(__('Holding the most'))}</h3></div>
						${(d.busiest || []).length ? `<table class="ip-table ip-mini"><tbody>${
							d.busiest.map((b) => `<tr data-loc="${esc(b.location)}">
								<td><span class="ip-led-loc-cell">${esc(b.label)}</span></td>
								<td class="ip-muted">${esc(__('{0} item(s)', [b.items]))}</td>
								<td class="ip-num"><b>${format_number(b.qty)}</b></td>
								<td class="ip-num ip-muted">${b.fill == null ? '' : Math.round(b.fill) + '% ' + esc(__('full'))}</td>
							</tr>`).join('')}</tbody></table>`
							: `<div class="ip-mini-empty">${esc(__('Nothing is on a location yet.'))}</div>`}
					</div>
					<div class="ip-card ip-fade" style="--i:5">
						<div class="ip-card-head"><h3>${esc(__('Busiest this week'))}</h3></div>
						${(d.active_locations || []).length ? `<table class="ip-table ip-mini"><tbody>${
							d.active_locations.map((a) => `<tr>
								<td><span class="ip-led-loc-cell">${esc(a.location)}</span></td>
								<td class="ip-num"><b>${a.moves}</b></td>
								<td class="ip-muted">${esc(__('movement(s)'))}</td>
							</tr>`).join('')}</tbody></table>`
							: `<div class="ip-mini-empty">${esc(__('Nothing has moved in the last week.'))}</div>`}
					</div>
				</div>

				<div class="ip-location-title">${esc(__('Location Health'))}</div>
				<div class="ip-kpis"><div class="ip-health"></div></div>`);

			// The partition should always balance. When it stops, this is where it shows.
			this.api('get_drift', { warehouse: this.scope }).then((rows) => {
				const n = (rows || []).length;
				this.$content.find('.ip-health').replaceWith(`
					<div class="ip-kpi ip-kpi-${n ? 'amber' : 'green'} ip-fade ip-click" data-check="1" style="--i:0">
						<div class="ip-kpi-icon"><i class="fa ${n ? 'fa-balance-scale' : 'fa-check-circle'}"></i></div>
						<div><div class="ip-kpi-value">${n}</div>
						<div class="ip-kpi-label">${esc(n
							? __('items claiming more than the warehouse holds')
							: __('every location balance matches real stock'))}</div></div>
					</div>`);
				this.$content.find('[data-check]').on('click', () => {
					this.dashMode = 'check';
					this.show('dashboard');
				});
			});

			this.$content.find('[data-loc]').on('click', () => this.show('warehouse'));
			this.$content.find('[data-dock]').on('click', () => {
				localStorage.setItem('ip_dock_open', '1');
				this.show('warehouse');
			});
		});
	}

	tile(icon, value, label, sub, cls) {
		const esc = frappe.utils.escape_html;
		return `<div class="ip-kpi ip-kpi-${cls} ip-fade" style="--i:0">
			<div class="ip-kpi-icon"><i class="fa ${icon}"></i></div>
			<div><div class="ip-kpi-value">${esc(String(value))}</div>
			<div class="ip-kpi-label">${esc(label)}</div>
			<div class="ip-kpi-sub">${esc(sub)}</div></div>
		</div>`;
	}

	scope_label() {
		if (!this.scope) return '<span class="ip-scope-chip">All my warehouses</span>';
		const w = this.wmap[this.scope];
		const grp = w && w.is_group ? ' (incl. children)' : '';
		return `<span class="ip-scope-chip">${frappe.utils.escape_html((w && w.warehouse_name) || this.scope)}${grp}</span>`;
	}

	// ------------------------------------------------------------------ WAREHOUSE EXPLORER
	// Two ways to read the same warehouse:
	//   Contents — what is on every location (the default: stock is the point)
	//   Layout   — the zones and locations themselves, without the stock detail
	// Layout is the map you use when you are organising the place rather than working it.
	render_warehouse() {
		const esc = frappe.utils.escape_html;
		// picked locations, kept across a quiet refresh but not across a visit elsewhere
		this.selection = this.selection || new Set();
		const search = this.whSearch || '';
		const view = this.locView || (this.locView = 'contents');
		this.$content.html(`
			<div class="ip-toolbar">
				${this.ctx.can_manage ? `
					<button class="ip-btn ip-btn-primary ip-new-location"><i class="fa fa-plus"></i> New Location</button>
					<button class="ip-btn ip-zones-btn"><i class="fa fa-th-large"></i> ${esc(__('Zones'))}</button>
` : ''}
				${this.ctx.is_preparer ? `<button class="ip-btn ip-move-btn" title="${esc(
					__('Find an item and move it between locations'))}"><i class="fa fa-exchange"></i> ${
					esc(__('Move stock'))}</button>` : ''}
				<button class="ip-btn ip-export-btn" title="${esc(
					__('Download what is on screen as an Excel workbook'))}"><i class="fa fa-file-excel-o"></i> ${
					esc(__('Export'))}</button>
				<div class="ip-viewtoggle" role="group" aria-label="${esc(__('View'))}">
					<button class="ip-vt${view === 'contents' ? ' on' : ''}" data-view="contents"
						title="${esc(__('Show what each location holds'))}"><i class="fa fa-cubes"></i> ${esc(__('Contents'))}</button>
					<button class="ip-vt${view === 'layout' ? ' on' : ''}" data-view="layout"
						title="${esc(__('Show the zones and locations only'))}"><i class="fa fa-map-o"></i> ${esc(__('Layout'))}</button>
				</div>
				<select class="ip-input ip-zone-filter"><option value="">${esc(__('All zones'))}</option></select>
				<label class="ip-toggle" title="${esc(__('Leave out locations that hold nothing'))}">
					<input type="checkbox" class="ip-hide-empty-loc"${this.hideEmptyLoc ? ' checked' : ''}>
					${esc(__('Hide empty locations'))}</label>
				<label class="ip-toggle" title="${esc(__('Leave out zones whose locations all hold nothing'))}">
					<input type="checkbox" class="ip-hide-empty-zone"${this.hideEmptyZone ? ' checked' : ''}>
					${esc(__('Hide empty zones'))}</label>
				<div class="ip-search"><i class="fa fa-search"></i>
					<input class="ip-input ip-wh-search" placeholder="${esc(__('Search item, barcode or location…'))}" value="${esc(search)}"></div>
				${this.ctx.can_manage ? '<div class="ip-selbar" hidden></div>' : ''}
			</div>
			<div class="ip-explorer"><div class="ip-loading"><div class="ip-spin"></div></div></div>`);

		const $wrap = this.$content.find('.ip-explorer');
		const load = () => {
			this.api('get_locations_with_items', { warehouse: this.scope, search: this.whSearch || '' }).then((secs) => {
				if (!secs.length) {
					$wrap.html(`<div class="ip-empty-lg"><i class="fa fa-inbox"></i>
						<div>${esc(__('No locations here yet.'))}</div>
						<div class="ip-muted" style="font-size:12px;margin-top:6px">${esc(
							__('Create one, then put stock away from the bar below.'))}</div></div>`);
					return;
				}
				this.allSecs = secs;
				this.paint_locations($wrap);
			});
		};
		// zones are cheap and rarely change; the helper also serves the quiet refresh
		this.fill_zone_filter();
		load();

		this.$content.find('.ip-vt').on('click', (e) => {
			this.locView = $(e.currentTarget).data('view');
			this.render_warehouse();
		});
		this.$content.find('.ip-zone-filter').on('change', (e) => {
			this.zoneFilter = e.target.value;
			if (this.allSecs) this.paint_locations($wrap); else load();
		});
		this.$content.find('.ip-hide-empty-loc').on('change', (e) => {
			this.hideEmptyLoc = e.target.checked;
			this.remember('hide_empty_loc', this.hideEmptyLoc);
			this.paint_locations($wrap);
		});
		this.$content.find('.ip-hide-empty-zone').on('change', (e) => {
			this.hideEmptyZone = e.target.checked;
			this.remember('hide_empty_zone', this.hideEmptyZone);
			this.paint_locations($wrap);
		});
		this.$content.find('.ip-zones-btn').on('click', () => this.zones_dialog());
		this.$content.find('.ip-move-btn').on('click', () => this.move_dialog());
		this.$content.find('.ip-export-btn').on('click', () => this.export_locations());
		if (this.ctx.can_manage) this.bind_selection($wrap);

		let t;
		this.$content.find('.ip-wh-search').on('input', (e) => {
			this.whSearch = e.target.value;
			clearTimeout(t);
			t = setTimeout(load, 220);
		});
		// the dock lives alongside the board, not inside it — it survives searches and
		// view switches, and it is the one place unassigned stock is shown.
		// Building the screen afresh starts it afresh: its own search is carried over a
		// repaint of the board beneath it, not across a trip to another screen.
		if (this.ctx.is_preparer || this.ctx.can_manage) {
			this.dock = null;
			this.render_unassigned_dock();
		}

		this.$content.find('.ip-new-location').on('click', () => this.create_locations_dialog());
		// after the dock, whose handle takes room at the bottom
		this.fit_explorer();
	}

	// The toolbar stays put and only the area below it scrolls (the Locations board, the
	// Ledger table). The area is first made as tall as the window allows from where it
	// starts, then gives back whatever that pushed below the fold — paddings, the edge of
	// its card, the room kept for the dock's handle — so the page itself never scrolls.
	// Re-measured when the window or the toolbar (which wraps when narrow) changes size.
	// The zone filter's options, for the first render and for the quiet refresh, so a zone
	// added, renamed or deleted in the Zones dialog appears without rebuilding the board.
	// "Not in a zone" is not a zone, so it is no longer mistaken for one that was deleted
	// and reset every time the view was drawn.
	fill_zone_filter() {
		const esc = frappe.utils.escape_html;
		return this.api('get_zones', { warehouse: this.scope }).then((zones) => {
			this.zones = zones || [];
			const $sel = this.$content.find('.ip-zone-filter');
			$sel.find('option:not(:first)').remove();
			this.zones.forEach((z) => $sel.append(
				`<option value="${esc(z.name)}"${z.name === this.zoneFilter ? ' selected' : ''}>${
					esc(z.zone_name || z.zone_code)}</option>`));
			let reset = false;
			if (this.zoneFilter && this.zoneFilter !== '__none__' && !this.zones.some((z) => z.name === this.zoneFilter)) {
				this.zoneFilter = '';
				reset = true;
			}
			$sel.append(`<option value="__none__"${this.zoneFilter === '__none__' ? ' selected' : ''}>${
				esc(__('Not in a zone'))}</option>`);
			$sel.val(this.zoneFilter || '');
			// the board may already be drawn with a zone that no longer exists
			const $wrap = this.$content.find('.ip-explorer');
			if (reset && this.allSecs && $wrap.length) this.paint_locations($wrap);
		});
	}

	// After an action on the board the data changed, not the page. show() rebuilt all of
	// it — the toolbar, a spinner in place of the board, the dock torn down and rebuilt,
	// the scroll back to the top — so every drop looked like a reload. This asks for the
	// same data and repaints the board where it is. The dock is only rebuilt when the
	// action touched unassigned stock, and keeps its search when it is.
	refresh_warehouse(opts) {
		opts = opts || {};
		const $wrap = this.$content && this.$content.find('.ip-explorer');
		if (this.current !== 'warehouse' || !$wrap || !$wrap.length) return this.show('warehouse');
		if (opts.zones) this.fill_zone_filter();
		const top = $wrap.scrollTop();
		this.api('get_locations_with_items', { warehouse: this.scope, search: this.whSearch || '' }).then((secs) => {
			if (!secs || !secs.length) return this.render_warehouse();
			this.allSecs = secs;
			this.paint_locations($wrap);
			$wrap.scrollTop(top);
		});
		if (opts.dock && (this.ctx.is_preparer || this.ctx.can_manage)) {
			// render_unassigned_dock carries this.dock.search over by itself
			this.teardown_dock();
			this.render_unassigned_dock();
			this.fit_explorer();
			$wrap.scrollTop(top);
		}
	}

	// The board, as a workbook.
	//
	// It exports what is on screen — the same warehouse, the same zone, the same search —
	// because a file that quietly ignored the filters would be read as the whole
	// warehouse and filed as such. The cover sheet repeats all three, since a spreadsheet
	// that has been mailed on no longer remembers where it came from.
	// One place that turns a set of arguments into a download, so every sheet this app
	// offers is asked for the same way.
	download_file(method, args, label) {
		const q = Object.keys(args || {})
			.filter((k) => args[k] !== '' && args[k] !== undefined && args[k] !== null)
			.map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(args[k]))
			.join('&');
		frappe.show_alert({ message: label || __('Building the file…'), indicator: 'blue' }, 3);
		window.open('/api/method/isoft_warehouse_location_management.isoft_location_manager.transfer.'
			+ method + (q ? '?' + q : ''), '_blank');
	}

	download_locations(args, label) {
		return this.download_file('download_locations', args, label);
	}

	export_locations() {
		const esc = frappe.utils.escape_html;
		const zone = this.zoneFilter === '__none__'
			? __('Not in a zone')
			: (this.zoneFilter
				? ((this.zones || []).find((z) => z.name === this.zoneFilter) || {}).zone_name
					|| this.zoneFilter
				: __('All zones'));
		// A selection on the board is the narrowest thing the operator has said, so it
		// wins over the filters: they asked for these shelves.
		const picked = Array.from(this.selection || []);
		const what = [
			[__('Warehouse'), this.scope || __('All warehouses you can see')],
			[__('Zone'), zone],
			[__('Search'), this.whSearch || __('Everything')],
		];
		if (picked.length) {
			what.push([__('Locations'), __('{0} selected on the board', [picked.length])]);
		}
		const d = new frappe.ui.Dialog({
			title: __('Export to Excel'),
			fields: [
				{ fieldtype: 'HTML', fieldname: 'what' },
				{
					fieldtype: 'Select', fieldname: 'fmt', label: __('Format'), default: 'xlsx',
					options: [
						{ value: 'xlsx', label: __('Excel workbook (.xlsx)') },
						{ value: 'pdf', label: __('PDF') },
					],
				},
				{
					fieldtype: 'Check', fieldname: 'hide_zero', default: 1,
					label: __('Leave out lines with no quantity'),
					description: __('A location keeps showing an item it has been emptied of. '
						+ 'In a workbook those are rows to scroll past.'),
				},
			],
			primary_action_label: __('Export'),
			primary_action: (values) => {
				d.hide();
				const args = {
					warehouse: this.scope || '',
					zone: this.zoneFilter || '',
					search: this.whSearch || '',
					hide_zero: values.hide_zero ? 1 : 0,
					fmt: values.fmt || 'xlsx',
					locations: picked.length ? JSON.stringify(picked) : '',
				};
				this.download_locations(args, args.fmt === 'pdf'
					? __('Building the PDF…') : __('Building the workbook…'));
			},
		});
		// the filters are named rather than assumed: a workbook taken from a filtered
		// board and read as the whole warehouse is a wrong number with a date on it
		d.get_field('what').$wrapper.html(`<div class="ip-exp">
			<div class="ip-exp-head">${esc(__('This exports what is on screen'))}</div>
			${what.map(([label, value]) => `<div class="ip-exp-line">
				<span>${esc(label)}</span><b>${esc(value)}</b></div>`).join('')}
		</div>`);
		d.show();
	}

	// Picking several locations to delete in one go. The checkbox lives on the column head
	// and on the layout tile, so the same selection survives switching between the two.
	bind_selection($wrap) {
		const $bar = this.$content.find('.ip-selbar');
		const paint = () => {
			const n = this.selection.size;
			$bar.prop('hidden', !n).html(!n ? '' : `
				<span class="ip-sel-count">${frappe.utils.escape_html(__('{0} selected', [n]))}</span>
				<button class="ip-btn ip-btn-light ip-sel-zone"><i class="fa fa-th-large"></i>${
					frappe.utils.escape_html(__('Move to zone'))}</button>
				<button class="ip-btn ip-btn-ghost ip-sel-del"><i class="fa fa-trash-o"></i>${
					frappe.utils.escape_html(__('Delete'))}</button>
				<button class="ip-btn ip-btn-light ip-sel-clear">${frappe.utils.escape_html(__('Clear'))}</button>`);
			$bar.find('.ip-sel-zone').on('click', () => this.zone_selected());
			$bar.find('.ip-sel-del').on('click', () => this.delete_selected());
			$bar.find('.ip-sel-clear').on('click', () => {
				this.selection.clear();
				$wrap.find('.ip-pick').prop('checked', false);
				paint();
			});
		};
		this.paint_selbar = paint;
		$wrap.on('change', '.ip-pick', (e) => {
			const name = String($(e.currentTarget).attr('data-sec'));
			if (e.currentTarget.checked) this.selection.add(name); else this.selection.delete(name);
			paint();
		});
		// the checkbox is not a way of opening the location
		$wrap.on('click', '.ip-pick-box', (e) => e.stopPropagation());
		paint();
	}

	// Filing the selection under a zone.
	//
	// Filing is not a stock movement — the goods do not move, only the way the warehouse
	// is described — so it is offered wherever locations are picked, and both views share
	// one selection. A zone belongs to a single warehouse, so a selection spanning two
	// says so rather than half-working.
	zone_selected() {
		const esc = frappe.utils.escape_html;
		const names = Array.from(this.selection || []);
		if (!names.length) return;
		const picked = (this.allSecs || []).filter((x) => this.selection.has(x.location));
		const warehouses = Array.from(new Set(picked.map((x) => x.warehouse).filter(Boolean)));
		if (warehouses.length > 1) {
			frappe.msgprint({
				title: __('One warehouse at a time'),
				message: __('A zone belongs to one warehouse, and this selection spans {0}: {1}. Pick locations from one of them.',
					[warehouses.length, warehouses.join(', ')]),
				indicator: 'orange',
			});
			return;
		}
		const wh = warehouses[0] || this.leaf_scope();
		this.api('get_zones', { warehouse: wh, with_counts: 0 }).then((zs) => {
			const zones = Array.isArray(zs) ? zs : [];
			const d = new frappe.ui.Dialog({
				title: __('Move to zone'),
				fields: [
					{ fieldtype: 'HTML', fieldname: 'what' },
					{
						fieldtype: 'Select', fieldname: 'zone', label: __('Zone'), reqd: 0,
						options: [{ value: '', label: __('Not in a zone') }].concat(
							zones.map((z) => ({ value: z.name, label: z.zone_name || z.zone_code }))),
					},
				],
				primary_action_label: __('Move'),
				primary_action: (values) => {
					d.hide();
					this.api('set_location_zone', {
						locations: JSON.stringify(names), zone: values.zone || '',
					}).then((r) => {
						if (!r) return;
						(r.problems || []).forEach((m) =>
							frappe.msgprint({ message: m, indicator: 'orange' }));
						if (r.moved) {
							frappe.show_alert({
								message: __('{0} location(s) filed', [r.moved]), indicator: 'green',
							});
						}
						this.selection.clear();
						if (this.paint_selbar) this.paint_selbar();
						this.refresh_warehouse({ zones: true });
					});
				},
			});
			d.get_field('what').$wrapper.html(`<div class="ip-exp">
				<div class="ip-exp-head">${esc(__('What this changes'))}</div>
				<div class="ip-exp-line"><span>${esc(__('Locations'))}</span>
					<b>${esc(names.length)}</b></div>
				<div class="ip-exp-line"><span>${esc(__('Warehouse'))}</span>
					<b>${esc(wh || __('—'))}</b></div>
				<div class="ip-exp-line"><span>${esc(__('Stock'))}</span>
					<b>${esc(__('stays exactly where it is'))}</b></div>
			</div>`);
			d.show();
		});
	}

	delete_selected() {
		const esc = frappe.utils.escape_html;
		const names = Array.from(this.selection);
		if (!names.length) return;
		this.api('locations_delete_preview', { names: JSON.stringify(names) }).then((p) => {
			if (!p || !p.location_count) {
				frappe.msgprint(__('Nothing to delete.'));
				return;
			}
			const lines = [
				__('Delete {0} location(s): {1}.', [p.location_count,
					p.locations.map((l) => l.label).join(', ')]),
			];
			if (p.item_count) {
				lines.push(__('{0} item(s), {1} units, go back to unassigned stock. Nothing leaves the warehouse — it simply stops being on a location, and can be put away again from the bar at the bottom.',
					[p.item_count, format_number(p.total_qty)]));
			} else {
				lines.push(__('They are empty, so no stock moves.'));
			}
            if (p.declared_for) {
				lines.push(__('{0} item(s) name one of these as where they are picked from. That is cleared with it.', [p.declared_for]));
			}
			(p.refused || []).forEach((r) => lines.push(__('{0} is skipped: {1}.', [r.location, r.reason])));
			frappe.confirm(lines.map((x) => `<p>${esc(x)}</p>`).join(''), () => {
				this.api('delete_locations', { names: JSON.stringify(names) }).then((r) => {
					if (!r) return;
					frappe.show_alert({
						message: r.returned
							? __('{0} location(s) deleted — {1} item(s) back in unassigned stock', [r.count, r.returned])
							: __('{0} location(s) deleted', [r.count]),
						indicator: 'green',
					});
					this.selection.clear();
					this.refresh_warehouse({ dock: !!r.returned });
					if (this.paint_selbar) this.paint_selbar();
				});
			});
		});
	}

	// Moving an item without dragging it: find it, see every shelf holding it, say how much
	// comes off each, and where it goes. Unassigned stock is a row like any other, so the
	// same dialog puts goods away and takes them off a shelf.
	// Moving an item without dragging it: find it, see every shelf holding it, say how much
	// comes off each, and where it goes. Unassigned stock is a row like any other, so the
	// same dialog puts goods away and takes them off a shelf.
	move_dialog() {
		const esc = frappe.utils.escape_html;
		const state = { item: null, data: null, warehouse: null, to: '' };
		const d = new frappe.ui.Dialog({
			title: __('Move stock'),
			size: 'large',
			fields: [{ fieldtype: 'HTML', fieldname: 'body' }],
			primary_action_label: __('Move'),
			primary_action: () => submit(),
		});
		const $b = d.get_field('body').$wrapper;
		$b.html(`
			<div class="ip-mv">
				<div class="ip-search ip-mv-searchbox"><i class="fa fa-barcode"></i>
					<input class="ip-input ip-mv-q" autocomplete="off"
						placeholder="${esc(__('Scan a barcode, or type an item code or name'))}"></div>
				<div class="ip-mv-results"></div>
				<div class="ip-mv-body"><div class="ip-mv-hint">${esc(
					__('Find the item you want to move. You will see every location holding it.'))}</div></div>
			</div>`);
		const $q = $b.find('.ip-mv-q');
		const $results = $b.find('.ip-mv-results');
		const $body = $b.find('.ip-mv-body');
		const warehouse_of = () => (state.data || { warehouses: [] }).warehouses
			.find((w) => w.warehouse === state.warehouse) || null;
		const dest_label = () => {
			const w = warehouse_of();
			if (!state.to) return __('Not put away (unassigned)');
			const hit = (w ? w.destinations : []).find((x) => x.location === state.to);
			return hit ? hit.label : state.to;
		};

		const paint = () => {
			const w = warehouse_of();
			if (!w) {
				$body.html(`<div class="ip-mv-hint">${esc(__('That item is not in any warehouse you can see.'))}</div>`);
				return;
			}
			const many = (state.data.warehouses || []).length > 1;
			$body.html(`
				<div class="ip-mv-item">
					<div class="ip-mv-itemname"><b>${esc(state.data.item_code)}</b>
						<span class="ip-muted">${esc(state.data.item_name || '')}</span></div>
					${state.data.barcode ? `<div class="ip-barcode"><i class="fa fa-barcode"></i>${esc(state.data.barcode)}</div>` : ''}
					<button type="button" class="ip-mv-change">${esc(__('Change item'))}</button>
				</div>
				${many ? `<label class="ip-mv-field"><span>${esc(__('Warehouse'))}</span>
					<span class="ip-sel"><select class="ip-input ip-mv-whsel">${state.data.warehouses.map((x) => `
						<option value="${esc(x.warehouse)}"${x.warehouse === state.warehouse ? ' selected' : ''}>${
							esc(x.warehouse)} · ${format_number(x.on_hand)}</option>`).join('')}</select>
						<i class="fa fa-angle-down"></i></span></label>` : ''}
				<div class="ip-mv-tablewrap"><table class="ip-mv-table"><thead><tr>
					<th>${esc(__('Take from'))}</th>
					<th class="ip-mv-num">${esc(__('Here'))}</th>
					<th class="ip-mv-num">${esc(__('Move'))}</th>
					<th></th>
				</tr></thead><tbody>${w.places.map((p) => `
					<tr data-loc="${esc(p.location)}"${p.is_unassigned ? ' class="ip-mv-loose"' : ''}>
						<td><div class="ip-mv-code">${esc(p.code)}</div>${
							p.label && p.label !== p.code ? `<div class="ip-muted ip-mv-name">${esc(p.label)}</div>` : ''}</td>
						<td class="ip-mv-num">${format_number(p.qty)} <span class="ip-muted ip-mv-uom">${esc(state.data.uom || '')}</span></td>
						<td class="ip-mv-num"><input type="number" class="ip-input ip-mv-qty" min="0" step="any"
							max="${flt(p.qty)}" placeholder="0"></td>
						<td class="ip-mv-all"><button type="button" class="ip-mv-takeall"
							title="${esc(__('Move everything here'))}">${esc(__('All'))}</button></td>
					</tr>`).join('')}</tbody></table></div>
				<div class="ip-mv-foot">
					<div class="ip-mv-field ip-mv-dest">
						<span>${esc(__('Move to'))}</span>
						<span class="ip-mv-picker">
							<input class="ip-input ip-mv-to-q" autocomplete="off"
								placeholder="${esc(__('Search a location…'))}" value="${esc(dest_label())}">
							<div class="ip-mv-to-list" hidden></div>
						</span>
					</div>
					<div class="ip-mv-sum"></div>
				</div>`);
			summarise();
		};

		const destinations = () => {
			const w = warehouse_of();
			const list = [{ location: '', label: __('Not put away (unassigned)'), code: '' }];
			return list.concat((w ? w.destinations : []).map((x) => x));
		};

		const paint_dest_list = (q) => {
			const $list = $body.find('.ip-mv-to-list');
			q = (q || '').trim().toLowerCase();
			const hits = destinations().filter((x) => !q
				|| String(x.label || '').toLowerCase().indexOf(q) !== -1
				|| String(x.code || '').toLowerCase().indexOf(q) !== -1);
			if (!hits.length) {
				$list.html(`<div class="ip-mv-none">${esc(__('No location matches.'))}</div>`).prop('hidden', false);
				return;
			}
            $list.html(hits.slice(0, 60).map((x) => `
				<button type="button" class="ip-mv-to-hit${x.location === state.to ? ' on' : ''}"
					data-loc="${esc(x.location)}">${esc(x.label)}${
					x.code && x.code !== x.label ? ` <span class="ip-muted">${esc(x.code)}</span>` : ''}</button>`).join(''))
				.prop('hidden', false);
		};

		const rows_entered = () => {
			const out = [];
			$body.find('tbody tr').each(function () {
				const qty = flt($(this).find('.ip-mv-qty').val());
				if (qty > 0) out.push({ from_location: String($(this).attr('data-loc')), qty: qty });
			});
			return out;
		};

		const summarise = () => {
			const w = warehouse_of();
			const target = state.to || (w && w.unassigned);
			const rows = rows_entered();
			const total = rows.reduce((a, r) => a + r.qty, 0);
			let over = null;
			$body.find('tbody tr').each(function () {
				const $tr = $(this);
				const qty = flt($tr.find('.ip-mv-qty').val());
				const here = flt($tr.find('.ip-mv-qty').attr('max'));
				$tr.toggleClass('is-over', qty > here + 0.000001);
				$tr.toggleClass('is-same', !!qty && String($tr.attr('data-loc')) === target);
				if (qty > here + 0.000001 && !over) over = $tr.find('.ip-mv-code').text();
			});
			let msg = `<span class="ip-muted">${esc(__('Enter how much to move'))}</span>`;
			if (over) msg = `<span class="ip-inv-minus">${esc(__('More than {0} holds', [over]))}</span>`;
			else if ($body.find('tr.is-same').length) msg = `<span class="ip-inv-minus">${esc(__('That is where it already is'))}</span>`;
			else if (total > 0) msg = `<b>${esc(__('Moving {0} to {1}', [format_number(total), dest_label()]))}</b>`;
			$body.find('.ip-mv-sum').html(msg);
		};

		const load = (item_code) => {
			$body.html(`<div class="ip-loading"><div class="ip-spin"></div></div>`);
			return this.api('item_placement', { item_code: item_code, warehouse: this.scope || '' })
				.then((data) => {
					state.item = item_code;
					state.data = data;
					// Open on the warehouse that actually holds the most of it, not the first by
					// name: with the page showing every warehouse, the first is rarely the one
					// the person is standing in.
					const keep = (data.warehouses || []).some((w) => w.warehouse === state.warehouse);
					if (!keep) {
						const best = (data.warehouses || []).slice()
							.sort((a, b) => flt(b.on_hand) - flt(a.on_hand))[0];
						state.warehouse = (best || {}).warehouse || null;
					}
					state.to = '';
					paint();
				});
		};

		const choose = (item_code) => {
			$results.empty();
			$q.val('');
			load(item_code);
		};

		let timer;
		const search = () => {
			const q = ($q.val() || '').trim();
			if (q.length < 2) { $results.empty(); return; }
			this.api('move_search_items', { q: q, warehouse: this.scope || '' }).then((rows) => {
				if (($q.val() || '').trim() !== q) return;   // a later keystroke already won
				if (!rows || !rows.length) {
					$results.html(`<div class="ip-mv-none">${esc(__('Nothing here matches {0}.', [q]))}</div>`);
					return;
				}
				// A scanned barcode names one item and nothing else, so it is taken straight
				// away. A typed code never is: ABC is also the beginning of ABCD, and choosing
				// for someone which of the two they meant is how the wrong item gets moved.
				if (rows.length === 1 && rows[0].barcode && rows[0].barcode === q) {
					choose(rows[0].item_code);
					return;
				}
				$results.html(`
					<div class="ip-mv-count">${esc(rows.length === 1
						? __('One item matches — pick it to go on')
						: __('{0} items match — pick the one you mean', [rows.length]))}</div>
					${rows.map((r) => `
					<button type="button" class="ip-mv-hit" data-item="${esc(r.item_code)}">
						<span class="ip-mv-hitname"><b>${esc(r.item_code)}</b>
							<span class="ip-muted">${esc(r.item_name || '')}</span>${
							r.barcode ? `<span class="ip-barcode"><i class="fa fa-barcode"></i>${esc(r.barcode)}</span>` : ''}</span>
						<span class="ip-mv-hitqty">${format_number(r.qty)} <span class="ip-muted">${esc(r.stock_uom || '')}</span></span>
					</button>`).join('')}`);
			});
		};

		$q.on('input', () => { clearTimeout(timer); timer = setTimeout(search, 180); });
		$q.on('keydown', (e) => {
			if (e.key !== 'Enter') return;
			e.preventDefault();
			clearTimeout(timer);
			search();
		});
		$b.on('click', '.ip-mv-hit', (e) => choose(String($(e.currentTarget).attr('data-item'))));
		$b.on('click', '.ip-mv-change', () => {
			state.item = null; state.data = null;
			$body.html(`<div class="ip-mv-hint">${esc(__('Find the item you want to move.'))}</div>`);
			$q.focus();
		});
		$b.on('change', '.ip-mv-whsel', (e) => { state.warehouse = String(e.target.value); state.to = ''; paint(); });
		$b.on('input', '.ip-mv-qty', summarise);
		$b.on('click', '.ip-mv-takeall', (e) => {
			const $tr = $(e.currentTarget).closest('tr');
			$tr.find('.ip-mv-qty').val(flt($tr.find('.ip-mv-qty').attr('max')));
			summarise();
		});
		// the destination picker: a search box over the warehouse's own locations
		$b.on('focus', '.ip-mv-to-q', (e) => { e.currentTarget.select(); paint_dest_list(''); });
		$b.on('input', '.ip-mv-to-q', (e) => paint_dest_list(e.target.value));
		$b.on('mousedown', '.ip-mv-to-hit', (e) => {
			e.preventDefault();
			state.to = String($(e.currentTarget).attr('data-loc'));
			$body.find('.ip-mv-to-q').val(dest_label());
			$body.find('.ip-mv-to-list').prop('hidden', true);
			summarise();
		});
		$b.on('blur', '.ip-mv-to-q', (e) => {
			setTimeout(() => {
				$body.find('.ip-mv-to-list').prop('hidden', true);
				$(e.target).val(dest_label());   // never leave a half-typed location showing
			}, 120);
		});
		$b.on('keydown', '.ip-mv-to-q', (e) => {
			if (e.key === 'Escape') { $body.find('.ip-mv-to-list').prop('hidden', true); return; }
			if (e.key !== 'Enter') return;
			e.preventDefault();
			const $first = $body.find('.ip-mv-to-hit').first();
			if ($first.length) $first.trigger('mousedown');
		});

		const submit = () => {
			const w = warehouse_of();
			if (!w) { frappe.msgprint(__('Find an item first.')); return; }
			const rows = rows_entered();
			if (!rows.length) { frappe.msgprint(__('Enter how much to move, on at least one location.')); return; }
			if ($body.find('tr.is-over').length) { frappe.msgprint(__('One of those is more than the location holds.')); return; }
            if ($body.find('tr.is-same').length) { frappe.msgprint(__('A location cannot move stock to itself.')); return; }
			const to = state.to;
			const label = dest_label();
			d.get_primary_btn().prop('disabled', true);
			this.api('move_item', {
				warehouse: w.warehouse, item_code: state.item, to_location: to, rows: JSON.stringify(rows),
			}).then((r) => {
				if (!r) return;
				frappe.show_alert({ message: __('Moved {0} to {1}', [format_number(r.qty), label]), indicator: 'green' });
				this.refresh_warehouse({ dock: true });
				load(state.item);   // the dialog stays open, showing where it is now
			}).always(() => d.get_primary_btn().prop('disabled', false));
		};

		// The cursor belongs in the scan box the moment the dialog appears: a scanner types
		// wherever the focus is, and Bootstrap moves focus itself while the dialog animates
		// in. Take it back when that is done, with a timer in case the event already fired.
		d.$wrapper.one('shown.bs.modal', () => $q.focus());
		d.show();
		setTimeout(() => { if (document.activeElement !== $q[0]) $q.focus(); }, 400);
	}

	fit_explorer(selector) {
		const $wrap = this.$content.find(selector || '.ip-explorer');
		if (!$wrap.length) return;
		window.scrollTo(0, 0);
		const fit = () => {
			const el = $wrap[0];
			if (!el.isConnected) return;
			el.style.height = Math.max(220, Math.floor(window.innerHeight - el.getBoundingClientRect().top)) + 'px';
			const over = document.documentElement.scrollHeight - window.innerHeight;
			if (over > 0) el.style.height = Math.max(220, el.offsetHeight - over) + 'px';
		};
		fit();
		$(window).off('resize.ipwh').on('resize.ipwh', frappe.utils.debounce(fit, 80));
		if (this._wh_ro) this._wh_ro.disconnect();
		this._wh_ro = window.ResizeObserver ? new ResizeObserver(() => fit()) : null;
		const toolbar = this.$content.find('.ip-toolbar')[0];
		if (this._wh_ro && toolbar) this._wh_ro.observe(toolbar);
	}

	teardown_explorer_fit() {
		$(window).off('resize.ipwh');
		if (this._wh_ro) { this._wh_ro.disconnect(); this._wh_ro = null; }
	}

	// ---- reconciliation, reached from the Dashboard ----
	// The partition should always balance. It stops balancing when stock leaves through
	// a document the app does not mirror, so this is the page that says whether the
	// location ledger can still be trusted.
	render_check_panel() {
		const esc = frappe.utils.escape_html;
		this.$content.html(`
			<div class="ip-panel ip-fade" style="--i:0">
				<div class="ip-panel-head">
					<button class="ip-back" title="${__('Back')}"><i class="fa fa-arrow-left"></i></button>
					<div class="ip-panel-title">${__('Locations vs Real Stock')}</div>
				</div>
				<div class="ip-panel-body"><div class="ip-loading"><div class="ip-spin"></div></div></div>
			</div>`);
		this.$content.find('.ip-back').on('click', () => { this.dashMode = null; this.show('dashboard'); });

		const load = () => this.api('get_drift', { warehouse: this.scope }).then((rows) => {
			const $b = this.$content.find('.ip-panel-body');
			if (!rows.length) {
				$b.html(`<div class="ip-empty-lg"><i class="fa fa-check-circle"></i>
					<div>${esc(__('Every location balance matches real stock.'))}</div></div>`);
				return;
			}
			$b.html(`
				<div class="ip-muted" style="margin-bottom:12px">${esc(__(
					'{0} item(s) where the locations claim more than the warehouse holds. This happens when stock ' +
					'leaves on a document that never named a location — correcting one posts a Stock Out so the ' +
					'change is on the record.', [rows.length]))}</div>
				<table class="ip-table"><thead><tr>
					<th>${esc(__('Item'))}</th><th>${esc(__('Warehouse'))}</th>
					<th class="ip-num">${esc(__('Locations claim'))}</th>
					<th class="ip-num">${esc(__('Really there'))}</th>
					<th class="ip-num">${esc(__('Over'))}</th><th></th></tr></thead>
				<tbody>${rows.map((r) => `<tr>
					<td><div class="ip-ti-code">${esc(r.item_code)}</div>
						<div class="ip-ti-name">${esc(r.item_name || '')}</div></td>
					<td>${esc(r.warehouse)}</td>
					<td class="ip-num">${format_number(r.assigned)}</td>
					<td class="ip-num">${format_number(r.bin_qty)}</td>
					<td class="ip-num" style="color:#b45309;font-weight:700">${format_number(r.over_claimed)}</td>
					<td><button class="ip-btn ip-btn-light ip-fix" data-item="${esc(r.item_code)}"
						data-wh="${esc(r.warehouse)}">${esc(__('Correct'))}</button></td>
				</tr>`).join('')}</tbody></table>`);

			$b.find('.ip-fix').on('click', (e) => {
				const $btn = $(e.currentTarget);
				frappe.confirm(
					__('Write {0} down to what the warehouse actually holds?', [$btn.data('item')]),
					() => this.api('clear_drift', { warehouse: $btn.data('wh'), item_code: $btn.data('item') })
						.then((r) => {
							frappe.show_alert({
								message: __('Corrected by {0}', [format_number(r.corrected)]),
								indicator: 'green',
							});
							load();
						})
				);
			});
		});
		load();
	}

	leaf_scope() {
		const w = this.wmap[this.scope];
		return this.scope && w && !w.is_group ? this.scope : '';
	}

	create_locations_dialog() {
		const d = new frappe.ui.Dialog({
			title: __('Create Locations'),
			size: 'large',
			fields: [
				{ fieldtype: 'Link', fieldname: 'warehouse', label: __('Warehouse'), options: 'Warehouse', reqd: 1,
					default: this.leaf_scope(),
					// only warehouses Isoft Location Manager is switched on for
					get_query: () => {
						const names = (this.warehouses || []).filter((w) => !w.is_group).map((w) => w.name);
						return { filters: names.length ? { name: ['in', names] } : { is_group: 0 } };
					} },
				{ fieldtype: 'HTML', fieldname: 'editor' },
			],
			primary_action_label: __('Create'),
			primary_action: (v) => {
				const rows = [];
				const seen = {};
				$w.find('.ip-loc-row').each(function () {
					const code = ($(this).find('.sc-code').val() || '').trim();
					if (!code || seen[code]) return;
					seen[code] = 1;
					rows.push({ location_code: code, description: ($(this).find('.sc-desc').val() || '').trim() || null });
				});
				if (!v.warehouse) { frappe.msgprint(__('Select a warehouse.')); return; }
				if (!rows.length) { frappe.msgprint(__('Add at least one location code.')); return; }
				this.api('create_locations', { warehouse: v.warehouse, rows: JSON.stringify(rows) }).then((res) => {
					d.hide();
					let msg = __('{0} location(s) created', [res.created]);
					if (res.skipped && res.skipped.length) msg += ' · ' + __('skipped (existing): {0}', [res.skipped.join(', ')]);
					frappe.show_alert({ message: msg, indicator: res.created ? 'green' : 'orange' });
					this.refresh_warehouse();
				});
			},
		});

		const $w = d.get_field('editor').$wrapper;
		$w.html(`
			<div class="ip-loc-tools">
				<div class="ip-muted" style="font-size:12px;margin-right:auto">${__(
					'Add a few locations here. For a whole warehouse — with zones, types and capacities — use Import / Export.')}</div>
			</div>
			<div class="ip-loc-head"><span class="h-code">${__('Location Code')}</span><span class="h-desc">${__('Description')}</span><span class="h-del"></span></div>
			<div class="ip-loc-rows"></div>
			<button type="button" class="ip-btn ip-btn-light ip-add-sec" style="margin-top:4px"><i class="fa fa-plus"></i> ${__('Add location')}</button>`);

		const addRow = (code, desc) => {
			const $r = $(`<div class="ip-loc-row">
				<input class="ip-input sc-code" placeholder="${__('e.g. A-01')}">
				<input class="ip-input sc-desc" placeholder="${__('Description (optional)')}">
				<button type="button" class="ip-row-del" title="${__('Remove')}"><i class="fa fa-times"></i></button>
			</div>`).appendTo($w.find('.ip-loc-rows'));
			if (code) $r.find('.sc-code').val(code);
			if (desc) $r.find('.sc-desc').val(desc);
			$r.find('.ip-row-del').on('click', () => { if ($w.find('.ip-loc-row').length > 1) $r.remove(); else { $r.find('input').val(''); } });
		};

		$w.find('.ip-add-sec').on('click', () => addRow());
		addRow();
		d.show();
	}

	// ------------------------------------------------------------------
	// What one location holds
	// ------------------------------------------------------------------
	// Editing a shelf is editing its contents, not its label. Every change here is a
	// re-shelving inside the same warehouse: lower a line and the difference goes back
	// to unassigned stock, raise it and it comes from there. Nothing on this screen can
	// invent or destroy stock.


	// ------------------------------------------------------------------
	// What one location holds
	// ------------------------------------------------------------------
	// Editing a shelf is editing its contents, not its label. Every change here is a
	// re-shelving inside the same warehouse: lower a line and the difference goes back
	// to unassigned stock, raise it and it comes from there. Nothing on this screen can
	// invent or destroy stock.
	// Deleting a location does not destroy stock — it stops a location claiming it, and
	// the goods show up as unassigned again, which is exactly what unassigned stock is.
	// The confirmation says so in those words, and says how much, because "are you sure"
	// on its own tells nobody anything.
	ask_delete_location(name) {
		const esc = frappe.utils.escape_html;
		this.api('location_delete_preview', { name: name }).then((info) => {
			if (!info) return;
			if (info.is_unassigned) {
				frappe.msgprint({
					title: __('Cannot delete'),
					message: __('Unassigned stock is derived, not stored — there is nothing there to delete.'),
					indicator: 'orange',
				});
				return;
			}

			const parts = [];
			if (info.item_count) {
				parts.push('<p>' + esc(__('{0} holds {1} of {2} item(s).',
					[info.label, format_number(info.total_qty), info.item_count])) + '</p>');
				parts.push('<p>' + esc(__(
					'Deleting it returns all of that to unassigned stock. Nothing leaves the warehouse '
					+ 'and no quantity changes — it simply stops being on a location, and can be put '
					+ 'away again from the bar at the bottom of the board.')) + '</p>');
				parts.push('<ul class="ip-del-items">' + (info.items || []).slice(0, 8).map((it) =>
					'<li><b>' + esc(it.item_code) + '</b> '
					+ esc(format_number(it.qty))
					+ (it.item_name && it.item_name !== it.item_code
						? ' <span class="ip-muted">' + esc(it.item_name) + '</span>' : '')
					+ '</li>').join('')
					+ (info.items.length > 8
						? '<li class="ip-muted">' + esc(__('+ {0} more', [info.items.length - 8])) + '</li>'
						: '')
					+ '</ul>');
			} else {
				parts.push('<p>' + esc(__('{0} is empty.', [info.label])) + '</p>');
			}
			if (info.declared_for) {
				parts.push('<p class="ip-del-warn">' + esc(__(
					'{0} item(s) name it as where they are picked from. That will be cleared.',
					[info.declared_for])) + '</p>');
			}
			parts.push('<p class="ip-muted">' + esc(__(
				'Every movement that named this location is kept, whatever happens to the location itself.')) + '</p>');

			frappe.confirm(parts.join(''), () => {
				this.api('delete_location', { name: name }).then((r) => {
					if (!r) return;
					const back = (r.returned || []).length;
					frappe.show_alert({
						message: back
							? __('{0} deleted — {1} item(s) back in unassigned stock', [info.label, back])
							: __('{0} deleted', [info.label]),
						indicator: 'green',
					});
					this.refresh_warehouse({ dock: back > 0 });
				});
			});
		});
	}

	location_edit_dialog(sec) {
		if (!sec) return;
		const esc = frappe.utils.escape_html;
		const name = sec.location || sec.name;

		const d = new frappe.ui.Dialog({
			title: __('Location {0}', [sec.location_name || sec.location_code || name]),
			size: 'large',
			fields: [{ fieldtype: 'HTML', fieldname: 'body' }],
			primary_action_label: __('Apply'),
			primary_action: () => apply(),
		});
		const $body = d.get_field('body').$wrapper;
		let contents = null;
		let zone_options = [];

		const rows_html = () => (contents.items || []).map((it) => `
			<tr data-item="${esc(it.item_code)}">
				<td>
					<div class="ip-ti-code">${esc(it.item_code)}</div>
					<div class="ip-ti-name">${esc(it.item_name || '')}</div>
					${it.barcode ? `<div class="ip-barcode"><i class="fa fa-barcode"></i>${esc(it.barcode)}</div>` : ''}
				</td>
				<td style="width:150px">
					<input type="number" class="ip-input ip-loc-qty" step="any" min="0"
						value="${flt(it.qty)}" data-was="${flt(it.qty)}">
					<div class="ip-loc-hint">${esc(__('{0} loose in the warehouse', [format_number(it.loose)]))}</div>
				</td>
				<td style="width:186px">
					<div class="ip-loc-defaults">
						<button type="button" class="ip-loc-def${it.default_out ? ' on' : ''}" data-dir="out"
							title="${esc(it.out_elsewhere
								? __('Pick from here instead of {0}', [it.out_elsewhere])
								: __('Take stock of this item from here first'))}">
							<i class="fa fa-sign-out"></i> ${esc(__('Pick from here'))}</button>
					</div>
					<div class="ip-loc-rowacts">
						<button class="ip-loc-return" type="button"
							${flt(it.qty) <= 0 ? 'disabled' : ''}>${esc(__('All to unassigned'))}</button>
						<button class="ip-loc-drop" type="button"
							title="${esc(__('Take this item off the location altogether'))}">
							<i class="fa fa-trash-o"></i></button>
					</div>
				</td>
			</tr>`).join('');

		const render = () => {
			const loc = contents.location;
			if (contents.is_unassigned) {
				$body.html(`<div class="ip-empty-lg"><i class="fa fa-inbox"></i>
					<div>${esc(__('Unassigned stock is whatever is left over.'))}</div>
					<div class="ip-muted" style="font-size:12px;margin-top:6px">${esc(
						__('It is calculated, not stored — manage it from the bar at the bottom of the board.'))}</div></div>`);
				d.get_primary_btn().hide();
				return;
			}
			// The frame is a fixed height and only the table inside it scrolls, so the
			// things you act on — what it holds, the export, the settings, Apply — stay
			// where they are however many items the shelf carries.
			$body.html(`
				<div class="ip-locform">
					<div class="ip-loc-head">
						<div><label>${esc(__('Warehouse'))}</label><div>${esc(loc.warehouse)}</div></div>
						<div><label>${esc(__('Type'))}</label><div>${esc(loc.location_type || '—')}</div></div>
						<div><label>${esc(__('Items'))}</label>
							<div class="ip-loc-count">${contents.items.length}</div></div>
						<div><label>${esc(__('Holding'))}</label>
							<div class="ip-loc-total">${format_number(contents.total_qty)}</div></div>
						<div class="ip-loc-headtools">
							<label class="ip-toggle ip-loc-qtytog" title="${esc(
								__('Leave the quantities off, for a sheet somebody is about to count from'))}">
								<input type="checkbox" class="ip-loc-withqty" checked>
								${esc(__('Qty'))}</label>
							<span class="ip-sel"><select class="ip-input ip-loc-fmt">
								<option value="xlsx">${esc(__('Excel'))}</option>
								<option value="pdf">${esc(__('PDF'))}</option>
							</select><i class="fa fa-angle-down"></i></span>
							<button class="ip-btn ip-btn-light ip-loc-export" title="${esc(
								__('Download what this location holds, as it is listed here'))}"><i
								class="fa fa-download"></i> ${esc(__('Export'))}</button>
						</div>
					</div>
					${contents.items.length > 7 ? `<div class="ip-search ip-loc-findbox">
						<i class="fa fa-search"></i>
						<input class="ip-input ip-loc-find" autocomplete="off"
							placeholder="${esc(__('Find an item on this shelf…'))}"></div>` : ''}
					<div class="ip-loc-scroll">
						${contents.items.length ? `
							<table class="ip-table ip-loc-table">
								<thead><tr>
									<th>${esc(__('Item'))}</th>
									<th>${esc(__('This location holds'))}</th>
									<th>${esc(__('Pick location'))}</th>
								</tr></thead>
								<tbody>${rows_html()}</tbody>
							</table>
							<div class="ip-loc-none" hidden>${esc(__('No item here matches that.'))}</div>`
							: `<div class="ip-empty-lg"><i class="fa fa-inbox"></i>
								<div>${esc(__('Nothing is kept here yet.'))}</div>
								<div class="ip-muted" style="font-size:12px;margin-top:6px">${esc(
									__('Drag an item onto this column, or use Put away on the bar below.'))}</div></div>`}
					</div>
					${contents.items.length ? `<div class="ip-loc-note">${esc(__(
						'Lower a quantity and the difference returns to unassigned stock. Raise it and it is taken from there — so a location can never claim more than the warehouse holds.'))}</div>` : ''}
				<div class="ip-loc-settings">
					${loc.is_unassigned ? '' : `<label>${esc(__('Code'))}
						<input class="ip-input ip-loc-code" value="${esc(loc.location_code || '')}"></label>`}
					<label>${esc(__('Name'))}
						<input class="ip-input ip-loc-name" value="${esc(
							loc.location_name && loc.location_name !== loc.location_code ? loc.location_name : '')}"
							placeholder="${esc(loc.location_code || '')}"></label>
					<label>${esc(__('Description'))}
						<input class="ip-input ip-loc-desc" value="${esc(loc.description || '')}"></label>
					<label>${esc(__('Zone'))}
						<select class="ip-input ip-loc-zone">
							<option value="">${esc(__('Not in a zone'))}</option>
							${zone_options.map((z) => `<option value="${esc(z.name)}"${
								z.name === (loc.zone || '') ? ' selected' : ''}>${
								esc(z.zone_name || z.zone_code)}</option>`).join('')}
						</select></label>
					<label class="ip-check"><input type="checkbox" class="ip-loc-active"
						${loc.is_active ? 'checked' : ''}> ${esc(__('Active'))}</label>
				</div></div>`);

			// A shelf with sixty lines on it is a list to search, not to scroll.
			$body.find('.ip-loc-find').on('input', (e) => {
				const q = (e.target.value || '').trim().toLowerCase();
				let shown = 0;
				$body.find('.ip-loc-table tbody tr').each(function () {
					const hit = !q || $(this).text().toLowerCase().indexOf(q) !== -1;
					$(this).toggle(hit);
					if (hit) shown += 1;
				});
				$body.find('.ip-loc-none').prop('hidden', !!shown);
			});

			// This location alone, in the format chosen beside the button. The one thing
			// it needs to be asked is already on screen, so asking it again in a dialog
			// of its own would only be a second click. Empty lines are kept: the table
			// above lists them, and a file that disagreed with the screen it came from
			// would be the wrong file.
			$body.find('.ip-loc-export').on('click', () => {
				const fmt = $body.find('.ip-loc-fmt').val() || 'xlsx';
				this.download_locations({
					warehouse: loc.warehouse || '',
					locations: JSON.stringify([name]),
					hide_zero: 0,
					fmt: fmt,
					with_qty: $body.find('.ip-loc-withqty').is(':checked') ? 1 : 0,
				}, fmt === 'pdf' ? __('Building the PDF…') : __('Building the workbook…'));
			});

			$body.find('.ip-loc-return').on('click', (e) => {
				const $row = $(e.currentTarget).closest('tr');
				$row.find('.ip-loc-qty').val(0);
			});

			// Zeroing a quantity returns the stock but keeps the row — that is how a
			// location remembers an item belongs there. This is for when the memory is
			// the thing to be rid of: the item goes off the location entirely.
			$body.find('.ip-loc-drop').on('click', (e) => {
				const $row = $(e.currentTarget).closest('tr');
				const item = $row.data('item');
				const held = flt($row.find('.ip-loc-qty').data('was'));
				const drop = () => this.api('remove_item_from_location', {
					location: name, item_code: item,
				}).then((r) => {
					if (!r) return;
					frappe.show_alert({
						message: flt(r.returned) > 0
							? __('{0} taken off {1} — {2} back in unassigned stock',
								[item, contents.location.location_code || name, format_number(r.returned)])
							: __('{0} taken off {1}', [item, contents.location.location_code || name]),
						indicator: 'green',
					});
					reload();
				});

				if (held > 0) {
					frappe.confirm(
						__('{0} holds {1} of {2}. Taking it off returns that to unassigned stock — nothing leaves the warehouse.',
							[contents.location.location_code || name, format_number(held), item]),
						drop
					);
				} else {
					drop();
				}
			});

			// Only picking has a declared location. Where something is put away is decided
			// at the shelf by whoever is holding it, so there is nothing to declare.
			$body.find('.ip-loc-def').on('click', (e) => {
				const $btn = $(e.currentTarget);
				const dir = $btn.data('dir');
				const item = $btn.closest('tr').data('item');
				const on = $btn.hasClass('on') ? 0 : 1;
				this.api('set_item_default_location', {
					item_code: item, warehouse: contents.location.warehouse,
					location: name, direction: dir, on: on,
				}).then(() => {
					// the role belongs to one location at a time, so re-read rather than guess
					reload();
					frappe.show_alert({
						message: on ? __('Picked from here first') : __('Pick location cleared'),
						indicator: 'blue',
					});
				});
			});
		};

		// Re-read the location and redraw, keeping any quantities already typed in. Used
		// whenever something outside this table changes what the table is showing.
		const reload = () => this.api('get_location_contents', { location: name }).then((r) => {
			if (!r) return;
			const keep = collect();
			contents = r;
			render();
			keep.forEach((c) => $body.find(`tr[data-item="${c.item_code}"] .ip-loc-qty`).val(c.qty));
		});

		const collect = () => $body.find('tbody tr').map((_i, tr) => {
			const $tr = $(tr);
			const was = flt($tr.find('.ip-loc-qty').data('was'));
			const now = flt($tr.find('.ip-loc-qty').val());
			return Math.abs(now - was) < 0.000001
				? null
				: { item_code: $tr.data('item'), qty: now };
		}).get().filter(Boolean);

		const apply = () => {
			const changes = collect();
			const desc = $body.find('.ip-loc-desc').val();
			// Left blank, a location is called by its code — which is what creating one does,
			// so clearing the field puts it back rather than leaving it nameless.
			const label = ($body.find('.ip-loc-name').val() || '').trim()
				|| (contents.location && contents.location.location_code) || '';
			const active = $body.find('.ip-loc-active').is(':checked') ? 1 : 0;

			// filing a location under a zone is not a stock movement, so it rides along
			// with the other settings rather than being its own gesture
			const zone = $body.find('.ip-loc-zone').val() || '';
			const was_zone = (contents.location && contents.location.zone) || '';
			// Changing the code renames the record, so everything after it has to use the
			// name that comes back rather than the one this dialog was opened with.
			const $code = $body.find('.ip-loc-code');
			const code = $code.length ? ($code.val() || '').trim() : null;
			const save_settings = () => this.api('update_location', {
				name, location_name: label, description: desc, is_active: active,
				location_code: code,
			}).then((renamed) => (zone === was_zone
				? null
				: this.api('set_location_zone', { locations: JSON.stringify([renamed || name]), zone: zone })
					.then((r) => {
						((r && r.problems) || []).forEach((msg) =>
							frappe.msgprint({ message: msg, indicator: 'orange' }));
					})));

			if (!changes.length) {
				save_settings().then(() => {
					d.hide();
					frappe.show_alert({ message: __('Saved'), indicator: 'green' });
					this.refresh_warehouse();
				});
				return;
			}

			this.api('apply_location_contents', { location: name, rows: JSON.stringify(changes) })
				.then((r) => {
					if (!r) return;
					(r.problems || []).forEach((p) => frappe.msgprint({
						title: __('{0} could not be changed', [p.item_code]),
						message: p.message, indicator: 'orange',
					}));
					const moved = (r.applied || []).length;
					if (moved) {
						frappe.show_alert({
							message: __('{0} item(s) re-shelved', [moved]), indicator: 'green',
						});
					}
					return save_settings();
				})
				.then(() => { d.hide(); this.refresh_warehouse({ dock: true }); });
		};

		this.api('get_location_contents', { location: name }).then((r) => {
			if (!r) return;
			contents = r;
			// the zones offered are the ones in this location's own warehouse
			return this.api('get_zones', { warehouse: r.location && r.location.warehouse, with_counts: 0 })
				// a missing or odd reply must not blank the editor — the zone picker is the
				// least important thing in it
				.then((zs) => { zone_options = Array.isArray(zs) ? zs : []; render(); });
		});
		d.show();
	}


	// ---- which locations are on screen, and in what shape ----
	// Zone grouping is the same in both views: it is how the warehouse is described,
	// not a property of one of them.
	filtered_locations() {
		let all = this.allSecs || [];
		if (this.zoneFilter === '__none__') all = all.filter((s) => !s.zone);
		else if (this.zoneFilter) all = all.filter((s) => s.zone === this.zoneFilter);
		// Empty means holding nothing, not listing nothing: a shelf whose only lines have
		// run to zero is empty, however many of them it remembers.
		if (this.hideEmptyLoc) all = all.filter((s) => flt(s.total_qty) > 0.000001);
		return all;
	}

	// The zone groups a view should draw, with the empty ones left out when asked. A zone
	// with no locations at all never reaches here — the groups are built from locations —
	// so this is about zones whose locations are all empty.
	visible_groups(secs) {
		const groups = this.group_by_zone(secs);
		if (!this.hideEmptyZone) return groups;
		return groups.filter((g) => g.locations.some((s) => flt(s.total_qty) > 0.000001));
	}

	// How many loose rows to fetch at a time. A hundred is enough to work from without
	// making the bar feel like a page load; "All" is for the rare moment somebody wants
	// the lot, and is a number rather than a special case so the paging code stays one
	// path. Remembered per user, like the other choices on this screen.
	dock_size() {
		let n = 0;
		try { n = cint(localStorage.getItem('ip_dock_size:' + frappe.session.user)); } catch (e) { n = 0; }
		return n > 0 ? n : 100;
	}

	remember_dock_size(n) {
		try { localStorage.setItem('ip_dock_size:' + frappe.session.user, cint(n)); } catch (e) { /* no storage */ }
	}

	// A preference is this user's, and they may not be the only one at this machine.
	remember(key, value) {
		try {
			localStorage.setItem('ip_' + key + ':' + frappe.session.user, value ? '1' : '0');
		} catch (e) { /* private window, or storage full — the default still works */ }
	}

	recall(key) {
		try {
			return localStorage.getItem('ip_' + key + ':' + frappe.session.user) === '1';
		} catch (e) { return false; }
	}

	// Locations grouped into zones, in display order, with the unfiled ones last —
	// "not in a zone" is a real state to see, not an error to hide.
	group_by_zone(secs) {
		const groups = new Map();
		secs.forEach((s) => {
			const key = s.zone || '';
			if (!groups.has(key)) {
				groups.set(key, {
					zone: s.zone || '',
					label: s.zone ? (s.zone_name || s.zone_code || s.zone) : __('Not in a zone'),
					seq: s.zone ? 0 : 1e9,   // only "not in a zone" is pushed to the end
					warehouse: s.warehouse,
					locations: [],
				});
			}
			groups.get(key).locations.push(s);
		});
		// The zone code carries the order; numeric: true so MOVEL 2 comes before MOVEL 10.
		// Zones with no zone at all sort last, which is what the 1e9 sentinel is for.
		return Array.from(groups.values()).sort((a, b) => a.seq - b.seq
			|| String(a.label).localeCompare(String(b.label), undefined, { numeric: true }));
	}

	paint_locations($wrap) {
		const secs = this.filtered_locations();
		if (!secs.length) {
			$wrap.html(`<div class="ip-empty-lg"><i class="fa fa-filter"></i>
				<div>${frappe.utils.escape_html(__('No locations match this filter.'))}</div></div>`);
			return;
		}
		if (this.locView === 'layout') this.render_layout($wrap, secs);
		else this.render_kanban($wrap, secs);
	}

	// ------------------------------------------------------------------ LAYOUT VIEW
	// The map of the place: zones, the locations in them, and how full each one is.
	// No item lists — this is the view for organising the warehouse, and a wall of
	// stock detail is exactly what gets in the way of that.
	render_layout($wrap, secs) {
		const esc = frappe.utils.escape_html;
		const manage = this.ctx.can_manage;
		const groups = this.visible_groups(secs);

		$wrap.html(`<div class="ip-layout">${groups.map((g) => {
			const units = g.locations.reduce((a, s) => a + flt(s.total_qty), 0);
			const empty = g.locations.filter((s) => !flt(s.total_qty)).length;
			return `
			<section class="ip-zone${g.zone ? '' : ' ip-zone-unfiled'}" data-zone="${esc(g.zone)}"
				data-wh="${esc(g.warehouse)}">
				<header class="ip-zone-head">
					<div class="ip-zone-title">${esc(g.label)}</div>
					<div class="ip-zone-meta">${esc(__('{0} location(s)', [g.locations.length]))} ·
						${format_number(units)} ${esc(__('units'))}${
						empty ? ' · ' + esc(__('{0} empty', [empty])) : ''}</div>
				</header>
				<div class="ip-zone-body">${g.locations.map((s) => {
					return `
					<div class="ip-tile${flt(s.total_qty) ? '' : ' is-empty'}${manage ? ' ip-tile-move ip-openable' : ''}"
						${manage ? `draggable="true" title="${esc(__('Open this location'))}"` : ''}
						data-location="${esc(s.location)}" data-wh="${esc(s.warehouse)}">
						<div class="ip-tile-top">
							<span class="ip-tile-code">${esc(s.location_name || s.location_code || s.location)}</span>
							${manage ? `<label class="ip-pick-box" title="${esc(__('Select'))}">
								<input type="checkbox" class="ip-pick" data-sec="${esc(s.location)}"
									${this.selection && this.selection.has(s.location) ? 'checked' : ''}></label>` : ''}
							${manage ? `<button class="ip-tile-del" data-sec="${esc(s.location)}"
								title="${esc(__('Delete this location'))}"><i class="fa fa-trash-o"></i></button>` : ''}
						</div>
						${s.location_name && s.location_name !== s.location_code
							? `<div class="ip-tile-name">${esc(s.location_code)}</div>` : ''}
						<div class="ip-tile-stats">
							<span class="ip-tile-qty">${format_number(s.total_qty)}</span>
							<span class="ip-tile-items">${esc(__('{0} item(s)', [s.item_count]))}</span>
						</div>
						${s.location_type ? `<div class="ip-tile-type">${esc(s.location_type)}</div>` : ''}
					</div>`; }).join('')}</div>
			</section>`; }).join('')}</div>`);

		$wrap.on('click', '.ip-tile.ip-openable', (e) => {
			if ($(e.target).closest('.ip-pick-box, .ip-tile-del').length) return;
			const name = $(e.currentTarget).data('location');
			const sec = (this.allSecs || []).find((x) => x.location === name);
			if (sec) this.location_edit_dialog(sec);
		});
		$wrap.find('.ip-tile-del').on('click', (e) => {
			e.stopPropagation();
			this.ask_delete_location($(e.currentTarget).data('sec'));
		});
		if (manage) {
			this.bind_zone_dnd($wrap);
			this.bind_tile_drops($wrap);
		}
	}

	// Dragging a location tile onto another zone re-files it. Filing is not a stock
	// movement — the goods do not move, only the way the warehouse is described.
	// Layout view carries two different drags, and they must not be confused:
	//   a location tile onto a zone   — re-file the location (bind_zone_dnd)
	//   an item card onto a tile      — put that stock away there (this)
	// The first is a local `dragging`; the second is `this._drag`, set by the shared
	// drag source, which is what the unassigned dock hands over. Checking the right one
	// is the whole difference between the two gestures.
	bind_tile_drops($wrap) {
		const droppable = ($tile) =>
			this._drag
			&& $tile.data('wh') === this._drag.warehouse
			&& $tile.data('location') !== this._drag.from;

		$wrap.find('.ip-tile').on('dragover', (e) => {
			const $tile = $(e.currentTarget);
			if (!droppable($tile)) return;
			e.preventDefault();
			e.stopPropagation();          // the zone underneath must not claim it too
			$tile.addClass('is-drop-target');
		});
		$wrap.find('.ip-tile').on('dragleave', (e) => $(e.currentTarget).removeClass('is-drop-target'));
		$wrap.find('.ip-tile').on('drop', (e) => {
			const $tile = $(e.currentTarget);
			$tile.removeClass('is-drop-target');
			if (!droppable($tile)) return;
			e.preventDefault();
			e.stopPropagation();
			this.ask_move(this._drag, $tile.data('location'));
			this._drag = null;
			$('.ip-col, .ip-tile').removeClass('is-drop-target can-drop');
		});
	}

	bind_zone_dnd($wrap) {
		let dragging = null;
		$wrap.find('.ip-tile-move').on('dragstart', (e) => {
			dragging = {
				location: $(e.currentTarget).data('location'),
				warehouse: $(e.currentTarget).data('wh'),
			};
			$(e.currentTarget).addClass('is-dragging');
			(e.originalEvent.dataTransfer || {}).effectAllowed = 'move';
			try { e.originalEvent.dataTransfer.setData('text/plain', dragging.location); } catch (err) { /* Safari */ }
			$wrap.find('.ip-zone').each(function () {
				if ($(this).data('wh') === dragging.warehouse) $(this).addClass('can-drop');
			});
		});
		$wrap.find('.ip-tile-move').on('dragend', (e) => {
			$(e.currentTarget).removeClass('is-dragging');
			$wrap.find('.ip-zone').removeClass('can-drop is-drop-target');
		});
		$wrap.find('.ip-zone').on('dragover', (e) => {
			if (!dragging || $(e.currentTarget).data('wh') !== dragging.warehouse) return;
			if (this._drag) return;      // an item card is being carried, not a location
			e.preventDefault();
			$(e.currentTarget).addClass('is-drop-target');
		});
		$wrap.find('.ip-zone').on('dragleave', (e) => $(e.currentTarget).removeClass('is-drop-target'));
		$wrap.find('.ip-zone').on('drop', (e) => {
			e.preventDefault();
			const $zone = $(e.currentTarget);
			$wrap.find('.ip-zone').removeClass('can-drop is-drop-target');
			if (!dragging) return;
			const target = $zone.data('zone') || '';
			const moved = dragging; dragging = null;
			const sec = (this.allSecs || []).find((x) => x.location === moved.location);
			if (sec && (sec.zone || '') === target) return;
			this.api('set_location_zone', { locations: JSON.stringify([moved.location]), zone: target })
				.then((r) => {
					if (!r) return;
					(r.problems || []).forEach((p) => frappe.msgprint({ message: p, indicator: 'orange' }));
					if (r.moved) {
						frappe.show_alert({
							message: target
								? __('{0} filed under {1}', [moved.location, $zone.find('.ip-zone-title').text()])
								: __('{0} taken out of its zone', [moved.location]),
							indicator: 'blue',
						});
					}
					this.refresh_warehouse();
				});
		});
	}

	// ------------------------------------------------------------------ ZONE MANAGER
	zones_dialog() {
		const esc = frappe.utils.escape_html;
		const d = new frappe.ui.Dialog({
			title: __('Zones'),
			size: 'large',
			fields: [{ fieldtype: 'HTML', fieldname: 'body' }],
		});
		const $body = d.get_field('body').$wrapper;
		const warehouses = Object.keys(this.wmap || {}).filter((w) => !(this.wmap[w] || {}).is_group);
		let zones = [];

		const render = () => {
			$body.html(`
				<div class="ip-zone-note">${esc(__(
					'A zone groups the locations of one warehouse — an aisle, a cold room, a returns corner. It changes how the warehouse reads, never where stock is picked from.'))}</div>
				<table class="ip-table ip-zone-table">
					<thead><tr>
						<th style="width:110px">${esc(__('Code'))}</th>
						<th>${esc(__('Name'))}</th>
						<th style="width:180px">${esc(__('Warehouse'))}</th>
						<th style="width:96px">${esc(__('Locations'))}</th>
						<th style="width:40px"></th>
					</tr></thead>
					<tbody>${zones.length ? zones.map((z) => `
						<tr data-name="${esc(z.name)}">
							<td><input class="ip-input ip-z-code-edit" value="${esc(z.zone_code)}"></td>
							<td><input class="ip-input ip-z-name" value="${esc(z.zone_name || '')}"></td>
							<td class="ip-muted">${esc(z.warehouse)}</td>
							<td class="ip-muted">${esc(__('{0} filed', [cint(z.location_count)]))}</td>
							<td><button class="ip-z-del" title="${esc(__('Delete'))}">&times;</button></td>
						</tr>`).join('') : `<tr><td colspan="5" class="ip-muted" style="padding:14px">${
							esc(__('No zones yet. Add the first one below.'))}</td></tr>`}</tbody>
				</table>
				<div class="ip-zone-new">
					<input class="ip-input ip-z-code" placeholder="${esc(__('Code e.g. FRONT'))}" style="width:130px">
					<input class="ip-input ip-z-label" placeholder="${esc(__('Name e.g. Front Aisle'))}">
					<select class="ip-input ip-z-wh">${warehouses.map((w) =>
						`<option value="${esc(w)}"${w === this.scope ? ' selected' : ''}>${esc(w)}</option>`).join('')}</select>
					<button class="ip-btn ip-btn-primary ip-z-add"><i class="fa fa-plus"></i> ${esc(__('Add zone'))}</button>
				</div>`);

			$body.find('.ip-z-add').on('click', () => {
				const code = ($body.find('.ip-z-code').val() || '').trim();
				if (!code) { frappe.msgprint(__('Give the zone a code.')); return; }
				this.api('save_zone', {
					warehouse: $body.find('.ip-z-wh').val(),
					zone_code: code,
					zone_name: $body.find('.ip-z-label').val() || '',
				}).then((r) => { if (r) load(); });
			});

			// The code is part of the zone's name, so changing it renames the zone and the
			// locations filed under it follow. Reload either way: a rename means the rows
			// on screen are pointing at a record that has moved.
			$body.find('.ip-z-name, .ip-z-code-edit').on('change', (e) => {
				const $tr = $(e.currentTarget).closest('tr');
				const z = zones.find((x) => x.name === $tr.data('name'));
				if (!z) return;
				const code = ($tr.find('.ip-z-code-edit').val() || '').trim();
				if (!code) {
					frappe.msgprint(__('A zone needs a code.'));
					$tr.find('.ip-z-code-edit').val(z.zone_code);
					return;
				}
				this.api('save_zone', {
					name: z.name, warehouse: z.warehouse, zone_code: code,
					zone_name: $tr.find('.ip-z-name').val(),
				}).then((r) => {
					if (!r) return;
					frappe.show_alert({ message: __('Saved'), indicator: 'green' });
					if (r.name !== z.name) load();
				});
			});

			$body.find('.ip-z-del').on('click', (e) => {
				const $tr = $(e.currentTarget).closest('tr');
				const z = zones.find((x) => x.name === $tr.data('name'));
				if (!z) return;
				frappe.confirm(
					cint(z.location_count)
						? __('Delete zone {0}? Its {1} location(s) stay exactly as they are — they just stop being filed under it.',
							[z.zone_name || z.zone_code, cint(z.location_count)])
						: __('Delete zone {0}?', [z.zone_name || z.zone_code]),
					() => this.api('delete_zone', { name: z.name }).then(() => load())
				);
			});
		};

		const load = () => this.api('get_zones', { warehouse: this.scope }).then((r) => {
			zones = r || [];
			render();
			this.zones = zones;
		});

		load();
		d.onhide = () => this.refresh_warehouse({ zones: true });
		d.show();
	}

	render_kanban($wrap, secs) {
		const esc = frappe.utils.escape_html;
		const movable = this.ctx.is_preparer;
		const manage = this.ctx.can_manage;
		// A warehouse that has never defined a zone should not suddenly grow a header
		// saying so, so the grouping only appears once there is something to group by.
		const zoned = (this.zones || []).length > 0;
		const column = (s, i) => {
			const count = s.item_count != null ? s.item_count : s.items.length;
			const hidden = count - (s.listed != null ? s.listed : s.items.length);
			return `
			<div class="ip-col ip-fade${s.is_unassigned ? ' ip-col-unassigned' : ''}${
				manage && !s.is_unassigned ? ' ip-openable' : ''}"
				${manage && !s.is_unassigned ? `title="${esc(__('Open this location'))}"` : ''}
				style="--i:${i}" data-location="${esc(s.location)}" data-wh="${esc(s.warehouse)}">
				<div class="ip-col-head">
					<div class="ip-col-title">${esc(s.is_unassigned
						? __('Unassigned Stock')
						: (s.location_name || s.location_code || s.location))}</div>
					<div class="ip-col-tools">
						<span class="ip-col-count">${count}</span>
						${manage && !s.is_unassigned ? `<label class="ip-pick-box" title="${esc(__('Select'))}">
							<input type="checkbox" class="ip-pick" data-sec="${esc(s.location)}"
								${this.selection && this.selection.has(s.location) ? 'checked' : ''}></label>` : ''}
						${this.ctx.can_manage
							? `<button class="ip-col-del" data-sec="${esc(s.location)}" title="${esc(__('Delete this location'))}"><i class="fa fa-trash-o"></i></button>`
							: ''}
					</div>
				</div>
				<div class="ip-col-sub">${!s.is_unassigned && s.location_name && s.location_name !== s.location_code
					? '<b class="ip-col-code">' + esc(s.location_code) + '</b> · ' : ''}${esc(s.warehouse)} · ${format_number(s.total_qty)} units${
					s.is_unassigned ? ' · <span class="ip-col-tag">' + esc(__('not put away yet')) + '</span>' : ''}</div>
				<div class="ip-col-body">
					${s.items.length ? s.items.map((it) => `
						<div class="ip-cardlet${movable ? ' ip-draggable' : ''}"
							${movable ? 'draggable="true"' : ''}
							data-item="${esc(it.item_code)}" data-qty="${flt(it.qty)}">
							<div class="ip-cardlet-main">
								<div class="ip-cardlet-code">${esc(it.item_code)}</div>
								<div class="ip-cardlet-name">${esc(it.item_name || '')}</div>
								${it.barcode ? `<div class="ip-barcode"><i class="fa fa-barcode"></i>${esc(it.barcode)}</div>` : ''}
							</div>
							<div class="ip-cardlet-qty${movable && !s.is_unassigned ? ' ip-editable' : ''}"
								title="${movable && !s.is_unassigned ? esc(__('Click to set what this shelf holds')) : ''}"
								>${format_number(it.qty)}</div>
						</div>`).join('') : `<div class="ip-col-empty">${esc(s.is_unassigned ? __('Everything here is put away') : __('Empty'))}</div>`}
					${hidden > 0 ? `<div class="ip-col-more">${esc(__('+ {0} more item(s) — search to narrow', [hidden]))}</div>` : ''}
				</div>
			</div>`; };

		if (!zoned) {
			$wrap.html(`<div class="ip-kanban">${secs.map(column).join('')}</div>`);
		} else {
			const groups = this.visible_groups(secs);
			$wrap.html(`<div class="ip-zoned">${groups.map((g) => `
				<section class="ip-zonerow${g.zone ? '' : ' ip-zone-unfiled'}">
					<header class="ip-zonerow-head">
						<span class="ip-zonerow-title">${esc(g.label)}</span>
						<span class="ip-zonerow-meta">${esc(__('{0} location(s)', [g.locations.length]))}</span>
					</header>
					<div class="ip-kanban">${g.locations.map(column).join('')}</div>
				</section>`).join('')}</div>`);
		}

		// The card is the way in — a pencil in the corner of every column was a small
		// target for the commonest thing there is to do here. Everything that already
		// means something else is left alone: the item cards so they can still be
		// dragged, the quantity so it can still be typed, the checkbox, the bin.
		$wrap.on('click', '.ip-col.ip-openable', (e) => {
			if ($(e.target).closest('.ip-cardlet, .ip-pick-box, .ip-col-del, .ip-col-more').length) return;
			const name = $(e.currentTarget).data('location');
			const sec = (secs || []).find((x) => x.location === name)
				|| (this.allSecs || []).find((x) => x.location === name);
			if (sec) this.location_edit_dialog(sec);
		});
		$wrap.find('.ip-col-del').on('click', (e) => {
			e.stopPropagation();
			this.ask_delete_location($(e.currentTarget).data('sec'));
		});
		if (movable) this.bind_board($wrap);
	}

	// ------------------------------------------------------------------
	// The board: drag a card to another shelf, or click a quantity to set it.
	// ------------------------------------------------------------------
	// Both are the same thing underneath — a re-shelving inside one warehouse. Nothing
	// leaves, nothing arrives, so there is no Stock Entry and no accounting: what a
	// shelf holds changes, and the difference is unassigned stock.
	// Both the board and the unassigned dock hand cards to the same gesture, so the drag
	// state lives on the app rather than inside either binder.
	bind_drag_source($scope, get_context) {
		$scope.find('.ip-draggable').on('dragstart', (e) => {
			const $card = $(e.currentTarget);
			this._drag = get_context($card);
			$card.addClass('is-dragging');
			(e.originalEvent.dataTransfer || {}).effectAllowed = 'move';
			try { e.originalEvent.dataTransfer.setData('text/plain', this._drag.item); } catch (err) { /* Safari */ }
			// light up everywhere it can land, rather than waiting to be hovered — a card
			// dragged out of the unassigned bar should not have to be guessed at
			const d = this._drag;
			// both views can receive it: a column in Contents, a location tile in Layout
			$('.ip-col, .ip-tile').each(function () {
				const $c = $(this);
				if ($c.data('wh') === d.warehouse && $c.data('location') !== d.from) {
					$c.addClass('can-drop');
				}
			});
		});
		$scope.find('.ip-draggable').on('dragend', (e) => {
			$(e.currentTarget).removeClass('is-dragging');
			$('.ip-col, .ip-tile').removeClass('is-drop-target can-drop');
		});
	}

	bind_board($wrap) {
		this.bind_drag_source($wrap, ($card) => {
			const $col = $card.closest('.ip-col');
			return {
				item: $card.data('item'),
				qty: flt($card.data('qty')),
				from: $col.data('location'),
				warehouse: $col.data('wh'),
			};
		});

		const droppable = (dragged, $col) =>
			dragged &&
			$col.data('wh') === dragged.warehouse &&
			$col.data('location') !== dragged.from;

		$wrap.find('.ip-col').on('dragover', (e) => {
			const $col = $(e.currentTarget);
			if (!droppable(this._drag, $col)) return;
			e.preventDefault();
			$col.addClass('is-drop-target');
		});
		// dragging within the board should also tuck the dock out of the way
		$wrap.find('.ip-draggable')
			.on('dragstart', () => this.$dock && this.$dock.addClass('is-tucked'))
			.on('dragend', () => this.$dock && this.$dock.removeClass('is-tucked'));
		$wrap.find('.ip-col').on('dragleave', (e) => $(e.currentTarget).removeClass('is-drop-target'));

		$wrap.find('.ip-col').on('drop', (e) => {
			e.preventDefault();
			const $col = $(e.currentTarget);
			$col.removeClass('is-drop-target');
			if (!droppable(this._drag, $col)) return;
			this.ask_move(this._drag, $col.data('location'));
			this._drag = null;
			$('.ip-col').removeClass('is-drop-target can-drop');
		});

		$wrap.find('.ip-cardlet-qty.ip-editable').on('click', (e) => {
			e.stopPropagation();
			const $qty = $(e.currentTarget);
			const $card = $qty.closest('.ip-cardlet');
			const $col = $card.closest('.ip-col');
			this.edit_section_qty({
				warehouse: $col.data('wh'),
				location: $col.data('location'),
				item: $card.data('item'),
				qty: flt($card.data('qty')),
			});
		});
	}

	// ------------------------------------------------------------------
	// The unassigned dock
	// ------------------------------------------------------------------
	// Everything the warehouse holds that is not yet on a shelf. It is derived, not
	// stored, so it is always right — and it is usually the largest thing in the
	// warehouse, so it gets a permanent handle pinned to the bottom of the screen
	// rather than a capped column.
	//
	// Three things make it feel right: it is fixed to the viewport (not parked at the
	// end of a long board), it animates on a measured height so open and close take the
	// same path, and it tucks itself away the moment you drag a card out — otherwise it
	// would be covering the shelves you are aiming for.
	render_unassigned_dock() {
		$('.ip-dock').remove();
		const esc = frappe.utils.escape_html;
		const open = localStorage.getItem('ip_dock_open') === '1';

		// Deliberately no backdrop: the board behind the dock is where cards are dropped,
		// so dimming it — let alone blocking it — would fight the whole point.
		const $dock = $(`
			<div class="ip-dock${open ? ' is-open' : ''}" role="region"
				aria-label="${esc(__('Unassigned stock'))}">
				<button class="ip-dock-handle" type="button" aria-expanded="${open}">
					<span class="ip-dock-grip" aria-hidden="true"></span>
					<span class="ip-dock-label">
						<span class="ip-dock-title">${esc(__('Unassigned Stock'))}</span>
						<span class="ip-dock-scope"></span>
					</span>
					<span class="ip-dock-count"><span class="ip-dock-items">—</span></span>
					<span class="ip-dock-hint">
						<span class="when-shut">${esc(__('not on a shelf yet — click to open'))}</span>
						<span class="when-open">${esc(__('press Esc to close'))}</span>
					</span>
					<span class="ip-dock-chev" aria-hidden="true"><i class="fa fa-chevron-up"></i></span>
				</button>
				<div class="ip-dock-panel">
					<div class="ip-dock-inner">
						<div class="ip-dock-tools">
							<div class="ip-search ip-dock-searchbox"><i class="fa fa-search"></i>
								<input class="ip-input ip-dock-search" autocomplete="off"
									placeholder="${esc(__('Search item or scan a barcode…'))}"
									value="${esc((this.dock && this.dock.search) || '')}"></div>
							<label class="ip-dock-size-wrap" title="${esc(__('How many to load at a time'))}">
								${esc(__('Show'))}
								<span class="ip-sel"><select class="ip-input ip-dock-size">
									${[50, 100, 200, 500].map((n) => `<option value="${n}"${
										n === this.dock_size() ? ' selected' : ''}>${n}</option>`).join('')}
									<option value="0"${this.dock_size() >= isoft_warehouse_location_management.ALL_LOOSE ? ' selected' : ''}>${
										esc(__('All'))}</option>
								</select><i class="fa fa-angle-down"></i></span></label>
							<label class="ip-dock-all" title="${esc(__('Select everything shown here'))}">
								<input type="checkbox" class="ip-dock-selall">
								${esc(__('Select all'))}</label>
							<div class="ip-dock-selbar" hidden></div>
							<div class="ip-dock-tip"><i class="fa fa-hand-rock-o"></i>
								${esc(__('Drag an item onto a location to put it away'))}</div>
							<button class="ip-dock-close" type="button" title="${esc(__('Close'))}">&times;</button>
						</div>
						<div class="ip-dock-scroll"><div class="ip-loading"><div class="ip-spin"></div></div></div>
					</div>
				</div>
			</div>`).appendTo(document.body);

		this.$dock = $dock;
		$('body').addClass('ip-has-dock');
		const $scroll = $dock.find('.ip-dock-scroll');
		// The same item can be loose in two warehouses, so a row is the pair of them. The
		// key is never written into the DOM — a separator safe in a string is not
		// necessarily safe in an attribute — so the card carries the two halves it is
		// already carrying anyway and the key is built from those.
		const key = (it) => (it.warehouse || '') + '\u0000' + (it.item_code || '');
		const card_key = ($card) => key({ warehouse: $card.attr('data-wh'), item_code: $card.attr('data-item') });
		this.dock = {
			// the panel's own search, carried over when the board repaints under it
			start: 0, search: (this.dock && this.dock.search) || '', rows: [], open: open,
			picked: new Set(), size: this.dock_size(),
		};

		// --- keep it aligned to the page, not to the window ---
		const place = () => {
			const el = this.$body && this.$body[0];
			if (!el) return;
			const r = el.getBoundingClientRect();
			$dock.css({ left: Math.round(r.left) + 'px', width: Math.round(r.width) + 'px' });
		};
		place();
		$(window).off('resize.ipdock').on('resize.ipdock', frappe.utils.debounce(place, 120));
		// The page also changes width without the window doing so: a scrollbar appearing
		// once the board has loaded, or the sidebar collapsing. Follow the page itself.
		if (this._dock_ro) this._dock_ro.disconnect();
		this._dock_ro = window.ResizeObserver ? new ResizeObserver(() => place()) : null;
		if (this._dock_ro && this.$body && this.$body[0]) this._dock_ro.observe(this.$body[0]);

		// --- height is measured, so opening and closing follow the same curve ---
		const measure = () => {
			const inner = $dock.find('.ip-dock-inner')[0];
			if (!inner) return 0;
			const max = Math.round(window.innerHeight * 0.52);
			return Math.min(inner.scrollHeight, max);
		};
		const sync_height = () => {
			$dock[0].style.setProperty(
				'--ip-dock-h', ($dock.hasClass('is-open') ? measure() : 0) + 'px'
			);
		};
		this._dock_sync = sync_height;

		const set_open = (want, transient) => {
			$dock.toggleClass('is-open', want);
			$dock.find('.ip-dock-handle').attr('aria-expanded', want);
			if (!transient) localStorage.setItem('ip_dock_open', want ? '1' : '0');
			this.dock.open = want;
			if (want && !this.dock.rows.length) load();
			else sync_height();
		};
		const user_set_open = (want) => {
			set_open(want);
			// opened by hand, so the cursor belongs in its own search box
			if (want) setTimeout(() => $dock.find('.ip-dock-search').focus(), 260);
		};

		const render_rows = () => {
			const single_wh = !!this.leaf_scope();
			const cards = this.dock.rows.map((it, i) => `
				<div class="ip-dock-card ip-draggable" draggable="true" style="--i:${Math.min(i, 7)}"
					data-item="${esc(it.item_code)}" data-qty="${flt(it.qty)}" data-wh="${esc(it.warehouse)}">
					<div class="ip-dock-card-main">
						<div class="ip-dock-card-code">${esc(it.item_code)}</div>
						<div class="ip-dock-card-name">${esc(it.item_name || '')}</div>
						${it.barcode ? `<div class="ip-barcode"><i class="fa fa-barcode"></i>${esc(it.barcode)}</div>` : ''}
						${single_wh ? '' : `<div class="ip-dock-card-wh">${esc(it.warehouse)}</div>`}
					</div>
					<div class="ip-dock-card-side">
						<div class="ip-dock-card-qty">${format_number(it.qty)}<span>${esc(it.stock_uom || '')}</span></div>
						<div class="ip-dock-card-acts">
							<label class="ip-pick-box" draggable="false" title="${esc(__('Select'))}">
								<input type="checkbox" class="ip-dock-pick"
									${this.dock.picked && this.dock.picked.has(key(it)) ? 'checked' : ''}></label>
							<button class="ip-dock-put" type="button">${esc(__('Put away'))}</button>
						</div>
					</div>
				</div>`).join('');

			$scroll.html(cards
				? `<div class="ip-dock-cards">${cards}</div>${this.dock.has_more
					? `<button class="ip-dock-more" type="button">${esc(__('Load more'))}</button>` : ''}`
				: `<div class="ip-dock-empty"><i class="fa fa-check-circle"></i>
					<div>${esc(this.dock.search
						? __('Nothing loose matches “{0}”.', [this.dock.search])
						: __('Everything here is on a shelf.'))}</div></div>`);

			this.bind_drag_source($scroll, ($card) => ({
				item: $card.data('item'),
				qty: flt($card.data('qty')),
				from: null,                       // out of unassigned: a put-away, not a transfer
				warehouse: $card.data('wh'),
			}));
			// Get out of the way of the locations the card is being aimed at — but not
			// until the next tick.
			//
			// The card being dragged lives inside this dock, and tucking it applies a
			// transform that shifts the card most of the way off screen. Doing that
			// synchronously inside `dragstart` moves the drag source out from under the
			// pointer before the browser has taken its drag image, and Chrome responds by
			// abandoning the drag: no dragover, no drop, nothing. Dragging between two
			// locations was unaffected precisely because those cards are not in the dock.
			$scroll.find('.ip-draggable')
				.on('dragstart', () => setTimeout(() => $dock.addClass('is-tucked'), 0))
				.on('dragend', () => $dock.removeClass('is-tucked'));

			$scroll.find('.ip-dock-put').on('click', (e) => {
				e.stopPropagation();
				const $card = $(e.currentTarget).closest('.ip-dock-card');
				this.ask_putaway({
					item: $card.data('item'),
					qty: flt($card.data('qty')),
					warehouse: $card.data('wh'),
				});
			});
			$scroll.find('.ip-dock-more').on('click', () => load(true));
			paint_picked();
			sync_height();
		};

		const load = (append) => {
			if (!append) { this.dock.start = 0; this.dock.rows = []; }
			// a shut bar shows a count and a total — fetching forty rows with their
			// names to render one number is most of what made this feel slow
			const shut = !$dock.hasClass('is-open');
			return this.api('get_unassigned', {
				warehouse: this.scope,
				search: this.dock.search,
				start: this.dock.start,
				limit: this.dock.size || this.dock_size(),
				counts_only: shut ? 1 : 0,
			}).then((r) => {
				if (!r) return;
				if (!r.counts_only) {
					this.dock.rows = append ? this.dock.rows.concat(r.items || []) : (r.items || []);
					this.dock.start = this.dock.rows.length;
					this.dock.has_more = r.has_more;
				}
				$dock.find('.ip-dock-items').text(this.dock.search
					? __('{0} items · {1} units match', [r.total_items, format_number(r.total_qty)])
					: __('{0} items · {1} units', [r.total_items, format_number(r.total_qty)]));
				// keep its own box showing what it is filtered by — unless the cursor is
				// in it, in which case the box is the one doing the filtering
				const $box = $dock.find('.ip-dock-search');
				if ($box.length && $box[0] !== document.activeElement && $box.val() !== this.dock.search) {
					$box.val(this.dock.search);
				}
				$dock.toggleClass('is-empty', !r.total_items);
				$dock.find('.ip-dock-scope').text(this.scope || __('All warehouses'));
				if (this.dock.open) render_rows(); else sync_height();
			});
		};

		// ---- picking several at once ------------------------------------
		// Dragging is for one card; a trolley of forty is a different gesture. The rows
		// that can be picked are the ones on screen, so the bar says how many that is
		// rather than implying it has the whole warehouse in hand.
		const picked_rows = () => (this.dock.rows || []).filter((it) => this.dock.picked.has(key(it)));

		const self = this;
		const paint_picked = () => {
			const rows = picked_rows();
			const $bar = $dock.find('.ip-dock-selbar');
			const $all = $dock.find('.ip-dock-selall');
            const shown = (this.dock.rows || []).length;
			$all.prop('checked', shown > 0 && rows.length === shown);
			$all.prop('indeterminate', rows.length > 0 && rows.length < shown);
			$dock.find('.ip-dock-card').each(function () {
				const $c = $(this);
				const on = self.dock.picked.has(card_key($c));
				$c.find('.ip-dock-pick').prop('checked', on);
				$c.toggleClass('is-picked', on);
			});
			if (!rows.length) { $bar.prop('hidden', true).empty(); return; }
			const units = rows.reduce((a, r) => a + flt(r.qty), 0);
			$bar.prop('hidden', false).html(`
				<span class="ip-sel-count">${frappe.utils.escape_html(
					__('{0} selected · {1} units', [rows.length, format_number(units)]))}</span>
				<button class="ip-btn ip-btn-primary ip-dock-putall" type="button">
					<i class="fa fa-sign-in"></i> ${frappe.utils.escape_html(__('Put away together'))}</button>
				<button class="ip-btn ip-btn-light ip-dock-selclear" type="button">${
					frappe.utils.escape_html(__('Clear'))}</button>`);
		};
		this._dock_paint_picked = paint_picked;

		$dock.on('change', '.ip-dock-pick', (e) => {
			const k = card_key($(e.currentTarget).closest('.ip-dock-card'));
			if (e.currentTarget.checked) this.dock.picked.add(k); else this.dock.picked.delete(k);
			paint_picked();
		});
		// a checkbox inside a draggable card must not start a drag
		$dock.on('mousedown click', '.ip-dock-card .ip-pick-box', (e) => e.stopPropagation());
		$dock.on('dragstart', '.ip-dock-card .ip-pick-box', (e) => { e.preventDefault(); e.stopPropagation(); });

		// A different page size is a different page: start again from the top rather than
		// appending a second helping of a different length onto the first.
		$dock.on('change', '.ip-dock-size', (e) => {
			const n = cint(e.target.value);
			this.dock.size = n > 0 ? n : isoft_warehouse_location_management.ALL_LOOSE;
			this.remember_dock_size(this.dock.size);
			this.dock.picked.clear();
			load();
		});
		$dock.on('click', '.ip-dock-size-wrap', (e) => e.stopPropagation());

		$dock.on('change', '.ip-dock-selall', (e) => {
			const on = e.currentTarget.checked;
			(this.dock.rows || []).forEach((it) => {
				if (on) this.dock.picked.add(key(it)); else this.dock.picked.delete(key(it));
			});
			paint_picked();
		});
		$dock.on('click', '.ip-dock-selclear', (e) => {
			e.stopPropagation();
			this.dock.picked.clear();
			paint_picked();
		});
		$dock.on('click', '.ip-dock-putall', (e) => {
			e.stopPropagation();
			this.putaway_selected(picked_rows());
		});

		$dock.find('.ip-dock-handle').on('click', () => user_set_open(!$dock.hasClass('is-open')));
		// its own box, for narrowing inside the loose stock without disturbing the board
		let dt;
		$dock.on('input', '.ip-dock-search', (e) => {
			this.dock.search = e.target.value;
			clearTimeout(dt);
			dt = setTimeout(() => load(), 250);
		});
		$dock.on('click', '.ip-dock-search', (e) => e.stopPropagation());
		$dock.find('.ip-dock-close').on('click', (e) => { e.stopPropagation(); user_set_open(false); });
		$(document).off('keydown.ipdock').on('keydown.ipdock', (e) => {
			if (e.key === 'Escape' && $dock.hasClass('is-open')) user_set_open(false);
		});
		// A click anywhere else puts it away, as a menu would. Not a click inside it, in a
		// dialog or dropdown opened from it, nor while one of its cards is being dragged.
		$(document).off('mousedown.ipdock touchstart.ipdock').on('mousedown.ipdock touchstart.ipdock', (e) => {
			if (!$dock.hasClass('is-open') || $dock.hasClass('is-tucked')) return;
			// while a search is on, this panel is half the answer — clicking the board to
			// aim at a location must not take that half away
			if (this.dock && this.dock.search) return;
			if (!document.body.contains(e.target)) return;
			if ($(e.target).closest('.ip-dock, .modal, .modal-backdrop, .awesomplete, .datepicker, .dropdown-menu, .ip-drawer-overlay').length) return;
			set_open(false);
		});


		// the count is worth showing even while the panel is shut; rows come with it only
		// when it is already open, so opening it never fetches twice
		load();
	}

	teardown_dock() {
		$('.ip-dock').remove();
		$(window).off('resize.ipdock');
		if (this._dock_ro) { this._dock_ro.disconnect(); this._dock_ro = null; }
		$(document).off('keydown.ipdock');
		$(document).off('mousedown.ipdock touchstart.ipdock');
		$('body').removeClass('ip-has-dock');
		this.$dock = null;
	}

	// Putting the picked loose stock away on one shelf.
	//
	// A location belongs to one warehouse, so a selection spanning two cannot land on
	// one shelf — it says so rather than putting half of it away. Everything picked goes
	// in whole: the dock's number is what is loose, and "put this lot on that rack" is
	// the thing being asked for. The server reads the loose quantities again as it
	// writes, so anything sold in the meantime is reported rather than invented.
	putaway_selected(rows) {
		const esc = frappe.utils.escape_html;
		if (!rows || !rows.length) return;
		const warehouses = Array.from(new Set(rows.map((r) => r.warehouse).filter(Boolean)));
		if (warehouses.length > 1) {
			frappe.msgprint({
				title: __('One warehouse at a time'),
				message: __('A location belongs to one warehouse, and this selection spans {0}: {1}. Narrow the bar to one of them, or pick within it.',
					[warehouses.length, warehouses.join(', ')]),
				indicator: 'orange',
			});
			return;
		}
		const warehouse = warehouses[0];
		const units = rows.reduce((a, r) => a + flt(r.qty), 0);
		const d = new frappe.ui.Dialog({
			title: __('Put away {0} item(s)', [rows.length]),
			fields: [
				{ fieldtype: 'HTML', fieldname: 'what' },
				{
					fieldtype: 'Link', fieldname: 'location', label: __('Location'),
					options: 'Warehouse Location', reqd: 1,
					get_query: () => ({
						filters: { warehouse: warehouse, is_active: 1, is_unassigned: 0 },
					}),
				},
			],
			primary_action_label: __('Put away'),
			primary_action: (values) => {
				d.hide();
				this.api('putaway_items', {
					warehouse: warehouse,
					to_location: values.location,
					items: JSON.stringify(rows.map((r) => ({ item_code: r.item_code, qty: flt(r.qty) }))),
				}).then((r) => {
					if (!r) return;
					(r.problems || []).forEach((m) => frappe.msgprint({ message: m, indicator: 'orange' }));
					if (r.items) {
						frappe.show_alert({
							message: __('{0} item(s), {1} units, put away in {2}',
								[r.items, format_number(r.moved), r.to_location]),
							indicator: 'green',
						});
					}
					if (this.dock) this.dock.picked.clear();
					this.refresh_warehouse({ dock: true });
				});
			},
		});
		const list = rows.slice(0, 8).map((r) => `<div class="ip-exp-line">
			<span>${esc(r.item_code)}</span><b>${format_number(r.qty)} ${esc(r.stock_uom || '')}</b></div>`).join('');
		d.get_field('what').$wrapper.html(`<div class="ip-exp">
			<div class="ip-exp-head">${esc(__('All of it goes onto the shelf you choose'))}</div>
			<div class="ip-exp-line"><span>${esc(__('Warehouse'))}</span><b>${esc(warehouse)}</b></div>
			<div class="ip-exp-line"><span>${esc(__('Items'))}</span><b>${rows.length}</b></div>
			<div class="ip-exp-line"><span>${esc(__('Units'))}</span><b>${format_number(units)}</b></div>
		</div>
		<div class="ip-exp" style="margin-top:8px">${list}${rows.length > 8
			? `<div class="ip-exp-line"><span>${esc(__('and {0} more', [rows.length - 8]))}</span><b></b></div>`
			: ''}</div>`);
		d.show();
	}

	ask_putaway(ctx) {
		const esc = frappe.utils.escape_html;
		const d = new frappe.ui.Dialog({
			title: __('Put away {0}', [ctx.item]),
			fields: [
				{
					fieldtype: 'HTML', fieldname: 'note',
					options: `<div class="ip-move-note">${esc(__(
						'{0} loose in {1}. Putting it on a shelf is re-shelving — no stock entry, no accounting.',
						[format_number(ctx.qty), ctx.warehouse]))}</div>`,
				},
				{
					fieldtype: 'Link', fieldname: 'location', label: __('Location'),
					options: 'Warehouse Location', reqd: 1,
					get_query: () => ({
						filters: { warehouse: ctx.warehouse, is_active: 1, is_unassigned: 0 },
					}),
				},
				{ fieldtype: 'Float', fieldname: 'qty', label: __('Quantity'), default: ctx.qty, reqd: 1 },
			],
			primary_action_label: __('Put away'),
			primary_action: (values) => {
				const qty = flt(values.qty);
				if (qty <= 0 || qty > ctx.qty + 0.000001) {
					frappe.msgprint(__('Enter between 0 and {0}.', [format_number(ctx.qty)]));
					return;
				}
				d.hide();
				this.api('move_between_locations', {
					warehouse: ctx.warehouse,
					item_code: ctx.item,
					from_location: null,
					to_location: values.location,
					qty: qty,
				}).then((r) => {
					if (!r) return;
					frappe.show_alert({
						message: __('Put {0} away in {1}', [format_number(qty), values.location]),
						indicator: 'green',
					});
					this.refresh_warehouse({ dock: true });
				});
			},
		});
		d.show();
	}

	ask_move(dragged, to_location) {
		const from_label = dragged.from || __('Unassigned');
		const d = new frappe.ui.Dialog({
			title: dragged.from ? __('Move {0}', [dragged.item]) : __('Put away {0}', [dragged.item]),
			fields: [
				{
					fieldtype: 'HTML', fieldname: 'note',
					options: `<div class="ip-move-note">${frappe.utils.escape_html(
						__('{0} → {1}. Re-shelving inside one warehouse: no stock entry, no accounting.',
							[from_label, to_location]))}</div>`,
				},
				{
					fieldtype: 'Float', fieldname: 'qty', label: __('Quantity'),
					default: dragged.qty, reqd: 1,
					description: __('{0} on that shelf', [format_number(dragged.qty)]),
				},
			],
			primary_action_label: __('Move'),
			primary_action: (values) => {
				const qty = flt(values.qty);
				if (qty <= 0 || qty > dragged.qty + 0.000001) {
					frappe.msgprint(__('Enter between 0 and {0}.', [format_number(dragged.qty)]));
					return;
				}
				d.hide();
				this.api('move_between_locations', {
					warehouse: dragged.warehouse,
					item_code: dragged.item,
					from_location: dragged.from || null,
					to_location: to_location,
					qty: qty,
				}).then((r) => {
					if (!r) return;
					frappe.show_alert({
						message: dragged.from
							? __('Moved {0} to {1}', [format_number(qty), to_location])
							: __('Put {0} away in {1}', [format_number(qty), to_location]),
						indicator: 'green',
					});
					this.refresh_warehouse({ dock: !dragged.from });
				});
			},
		});
		d.show();
	}

	edit_section_qty(ctx) {
		const d = new frappe.ui.Dialog({
			title: __('{0} on {1}', [ctx.item, ctx.location]),
			fields: [
				{
					fieldtype: 'Float', fieldname: 'qty', label: __('This shelf holds'),
					default: ctx.qty, reqd: 1,
				},
				{
					fieldtype: 'HTML', fieldname: 'note',
					options: `<div class="ip-move-note">${frappe.utils.escape_html(
						__('Lower it and the difference goes back to unassigned stock. Raise it and the ' +
							'difference is taken from unassigned — so a shelf can never claim more than the ' +
							'warehouse actually holds.'))}</div>`,
				},
			],
			primary_action_label: __('Set'),
			primary_action: (values) => {
				d.hide();
				this.api('set_location_qty', {
					warehouse: ctx.warehouse,
					item_code: ctx.item,
					location: ctx.location,
					qty: flt(values.qty),
				}).then((r) => {
					if (!r) return;
					const moved = flt(r.changed);
					frappe.show_alert({
						message: moved === 0
							? __('Unchanged')
							: (moved > 0
								? __('Took {0} from unassigned', [format_number(moved)])
								: __('Returned {0} to unassigned', [format_number(-moved)])),
						indicator: moved === 0 ? 'blue' : 'green',
					});
					this.refresh_warehouse({ dock: moved !== 0 });
				});
			},
		});
		d.show();
	}

	// ------------------------------------------------------------------ IMPORT / EXPORT
	// Two jobs, not three screens. Bringing a warehouse in is one thing you do; taking it
	// out is another; and *what* each acts on is a detail inside them rather than a mode
	// the whole page is in.
	//
	// A warehouse is described in three layers — the zones it is divided into, the
	// locations inside them, and what sits on each location — and they depend on each
	// other in that order. One workbook carries all three, so that is what both sides
	// speak: choose the layers and get one file; send one file back, and every sheet in
	// it is read, checked together, and applied in order.
	render_transfer() {
		const esc = frappe.utils.escape_html;
		const LAYERS = [
			{ key: 'zones', label: __('Zones'), note: __('The parts a warehouse is divided into') },
			{ key: 'locations', label: __('Locations'), note: __('The shelves, racks and bins themselves') },
			{ key: 'stock', label: __('Stock on locations'), note: __('What sits where') },
		];
		this.tExport = this.tExport || { zones: true, locations: true, stock: true };
		this.tTemplate = this.tTemplate || { zones: false, locations: true, stock: false };
		const any = (bag) => Object.keys(bag).some((k) => bag[k]);

		const picker = (which, chosen) => `
			<div class="ip-layers">
				${LAYERS.map((l) => `
					<label class="ip-layer${chosen[l.key] ? ' on' : ''}">
						<input type="checkbox" data-which="${which}" data-layer="${l.key}"
							${chosen[l.key] ? 'checked' : ''}>
						<span class="ip-layer-text">
							<span class="ip-layer-label">${esc(l.label)}</span>
							<span class="ip-layer-note">${esc(l.note)}</span>
						</span>
					</label>`).join('')}
			</div>`;

		this.$content.html(`
			<div class="ip-tsplit">
				<section class="ip-tpanel">
					<div class="ip-tpanel-head">
						<h3><i class="fa fa-upload"></i> ${esc(__('Import'))}</h3>
						<p>${esc(__('Send a workbook back. Every sheet in it is read and checked together — nothing is written unless all of it is right.'))}</p>
					</div>
					<ol class="ip-steps">
						<li>
							<span class="ip-step-title">${esc(__('Start from a template'))}</span>
							${picker('template', this.tTemplate)}
							<button class="ip-btn ip-t-template"${any(this.tTemplate) ? '' : ' disabled'}>
								<i class="fa fa-file-excel-o"></i> ${esc(__('Download template'))}</button>
						</li>
						<li>
							<span class="ip-step-title">${esc(__('Fill it in'))}</span>
							<div class="ip-step-note">${esc(__(
								'Required columns are marked with a star, and each sheet comes with a note explaining every column.'))}</div>
						</li>
						<li>
							<span class="ip-step-title">${esc(__('Send it back'))}</span>
							<label class="ip-filepick">
								<input type="file" class="ip-t-file" accept=".xlsx,.xls,.csv">
								<i class="fa fa-folder-open-o"></i>
								<span class="ip-filepick-label">${esc(__('Choose a workbook…'))}</span>
							</label>
						</li>
					</ol>
					<div class="ip-t-result"></div>
				</section>

				<section class="ip-tpanel">
					<div class="ip-tpanel-head">
						<h3><i class="fa fa-download"></i> ${esc(__('Export'))}</h3>
						<p>${esc(__('What is there now, as one workbook — in exactly the shape the importer accepts. Edit it and send it straight back.'))}</p>
					</div>
					<div class="ip-tpanel-body">
						${picker('export', this.tExport)}
						<div class="ip-step-note">${esc(
							this.scope ? __('From {0}', [this.scope]) : __('From every warehouse you can see'))}</div>
						<button class="ip-btn ip-btn-primary ip-t-export"${any(this.tExport) ? '' : ' disabled'}>
							<i class="fa fa-file-excel-o"></i> ${esc(__('Export workbook'))}</button>
					</div>
				</section>
			</div>`);

		const $c = this.$content;

		$c.find('.ip-layer input').on('change', (e) => {
			const $i = $(e.currentTarget);
			const bag = $i.data('which') === 'export' ? this.tExport : this.tTemplate;
			bag[$i.data('layer')] = $i.is(':checked');
			this.render_transfer();
		});

		// a workbook is a file, not JSON: it comes back through the download endpoint
		const download = (method, args) => {
			const q = Object.keys(args)
				.filter((k) => args[k] !== null && args[k] !== undefined && args[k] !== '')
				.map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(args[k]))
				.join('&');
			window.open('/api/method/' + method + (q ? '?' + q : ''), '_blank');
		};
		const chosen = (bag) => JSON.stringify(Object.keys(bag).filter((k) => bag[k]));
		const NS = 'isoft_warehouse_location_management.isoft_location_manager.transfer.';

		$c.find('.ip-t-template').on('click', () =>
			download(NS + 'download_template', { kinds: chosen(this.tTemplate) }));
		$c.find('.ip-t-export').on('click', () =>
			download(NS + 'download_export',
				{ kinds: chosen(this.tExport), warehouse: this.leaf_scope() || '' }));

		const $res = $c.find('.ip-t-result');
		$c.find('.ip-t-file').on('change', (e) => {
			const input = e.currentTarget;
			const file = input.files && input.files[0];
			$c.find('.ip-filepick-label').text((file && file.name) || __('Choose a workbook…'));
			if (!file) { $res.empty(); return; }
			$res.html(`<div class="ip-loading"><div class="ip-spin"></div></div>`);

			// read on the server, where the spreadsheet library already lives
			const reader = new FileReader();
			reader.onload = () => {
				this.api('transfer_read', { content: reader.result, filename: file.name })
					.then((d) => {
						if (!d || !d.sheets || !d.sheets.length) { $res.empty(); return; }
						this.api('transfer_check', { sheets: JSON.stringify(d.sheets) })
							.then((r) => { if (r) this.render_transfer_result($res, r, d.sheets); });
					});
			};
			reader.onerror = () => $res.html(
				`<div class="ip-t-bad">${esc(__('That file could not be read.'))}</div>`);
			reader.readAsDataURL(file);
		});
	}

	render_transfer_result($res, r, sheets) {
		const esc = frappe.utils.escape_html;
		const sheet_line = (s) => {
			const bits = [];
			if (s.summary.create) bits.push(__('{0} new', [s.summary.create]));
			if (s.summary.update) bits.push(__('{0} to update', [s.summary.update]));
			if (s.summary.set) bits.push(__('{0} to set', [s.summary.set]));
			return `
				<div class="ip-t-sheet${s.problems.length ? ' is-bad' : ''}">
					<div class="ip-t-sheet-head">
						<b>${esc(s.title)}</b>
						<span class="ip-muted">${esc(s.problems.length
							? __('{0} of {1} row(s) unusable', [s.problems.length, s.read])
							: (bits.join(' · ') || __('nothing to do')))}</span>
					</div>
					${s.problems.length ? `<ul class="ip-t-problems">${
						s.problems.slice(0, 25).map((p) => `<li>${esc(p)}</li>`).join('')}${
						s.problems.length > 25
							? `<li>${esc(__('… and {0} more', [s.problems.length - 25]))}</li>` : ''
					}</ul>` : ''}
				</div>`;
		};

		$res.html(`
			<div class="ip-t-report ${r.ok ? 'is-ok' : 'is-bad'}">
				<div class="ip-t-report-head"><b>${esc(r.ok
					? __('{0} row(s) read across {1} sheet(s), nothing wrong', [r.rows, r.sheets.length])
					: __('{0} problem(s) — nothing will be imported until they are fixed', [r.problems]))}</b></div>
				${r.sheets.map(sheet_line).join('')}
				${r.ok && r.rows ? `<button class="ip-btn ip-btn-primary ip-t-apply">
					<i class="fa fa-check"></i> ${esc(__('Import {0} row(s)', [r.rows]))}</button>` : ''}
			</div>`);

		$res.find('.ip-t-apply').on('click', () => {
			$res.find('.ip-t-apply').prop('disabled', true);
			this.api('transfer_apply', { sheets: JSON.stringify(sheets) }).then((d) => {
				if (!d) { $res.find('.ip-t-apply').prop('disabled', false); return; }
				const said = (d.sheets || []).map((x) => {
					const bits = [];
					if (x.created) bits.push(__('{0} created', [x.created]));
					if (x.updated) bits.push(__('{0} updated', [x.updated]));
					if (x.placed) bits.push(__('{0} put away', [format_number(x.placed)]));
					if (x.returned) bits.push(__('{0} returned to unassigned', [format_number(x.returned)]));
					return `<div class="ip-t-sheet"><div class="ip-t-sheet-head"><b>${esc(x.title)}</b>
						<span class="ip-muted">${esc(bits.join(' · ') || __('nothing to do'))}</span></div></div>`;
				}).join('');
				frappe.show_alert({ message: __('Imported'), indicator: 'green' });
				$res.html(`<div class="ip-t-report is-ok">
					<div class="ip-t-report-head"><b>${esc(__('Imported.'))}</b></div>${said}</div>`);
			});
		});
	}

	// ------------------------------------------------------------------ LOGS
	// ------------------------------------------------------------------ LEDGER
	// Every movement that touched a location, by warehouse, location and item. A
	// document line becomes one ledger line per end it names, so a transfer reads as an
	// out on the shelf it left and an in on the shelf it reached.
	render_ledger() {
		const esc = frappe.utils.escape_html;
		const PAGE = 50;
		const today = frappe.datetime.get_today();
		// Filters survive a visit to another screen. The dates open on today: the ledger
		// only grows, so asking for all of it by default is the expensive choice.
		this.ledger = this.ledger || { location: '', location_label: '', item: '', from_date: today, to_date: today };
		const L = this.ledger;

		this.$content.html(`
			<div class="ip-toolbar ip-led-toolbar">
				<label class="ip-led-date"><span>${esc(__('From'))}</span>
					<input type="date" class="ip-input ip-led-from" value="${esc(L.from_date || '')}"></label>
				<label class="ip-led-date"><span>${esc(__('To'))}</span>
					<input type="date" class="ip-input ip-led-to" value="${esc(L.to_date || '')}"></label>
				<div class="ip-search ip-led-locbox"><i class="fa fa-map-marker"></i>
					<input class="ip-input ip-led-loc" placeholder="${esc(__('All locations'))}" value="${esc(L.location_label || '')}">
					<button type="button" class="ip-led-clear" title="${esc(__('Show all locations'))}"${L.location ? '' : ' hidden'}>&times;</button></div>
				<div class="ip-search"><i class="fa fa-search"></i>
					<input class="ip-input ip-led-item" placeholder="${esc(__('Item code…'))}"
						value="${esc(L.item || '')}"></div>
				<div class="ip-led-note ip-muted"></div>
			</div>
			<div class="ip-card ip-led-card"><div class="ip-ledwrap"></div></div>`);

		const $wrap = this.$content.find('.ip-ledwrap');
		const $note = this.$content.find('.ip-led-note');

		// One page at a time: the next is asked for only when the table is scrolled near
		// its end, and only its rows are added. A reply to a filter that has since changed
		// is dropped (token).
		let token = 0, cursor = null, loading = false, done = false, count = 0;

		const head = (focused) => `
			<table class="ip-table ip-ledger">
				<thead><tr>
					<th>${esc(__('When'))}</th>
					<th>${esc(__('Item'))}</th>
					${focused ? `<th class="ip-num">${esc(__('In'))}</th><th class="ip-num">${esc(__('Out'))}</th>`
						: `<th class="ip-num">${esc(__('Qty'))}</th>`}
					<th>${esc(__('From'))}</th><th>${esc(__('To'))}</th>
					<th>${esc(__('Because of'))}</th>
				</tr></thead>
				<tbody></tbody>
			</table>
			<div class="ip-led-foot"></div>`;

		const row = (r, focused) => {
			const loc = (name, loose) => name
				? `<span class="ip-led-loc-cell${loose ? ' is-loose' : ''}">${esc(loose ? __('Unassigned') : name)}</span>`
				: '<span class="ip-muted">—</span>';
			return `<tr>
				<td class="ip-led-when">${esc(frappe.datetime.str_to_user(r.posting_date))}
					<span>${esc(r.posting_time || '')}</span></td>
				<td><div class="ip-ti-code">${esc(r.item_code)}</div>
					<div class="ip-ti-name">${esc(r.item_name || '')}</div></td>
				${focused
					? `<td class="ip-num ip-led-in">${r.direction === 'in' ? format_number(r.qty) : ''}</td>
					   <td class="ip-num ip-led-out">${r.direction === 'out' ? format_number(r.qty) : ''}</td>`
					: `<td class="ip-num">${format_number(r.qty)}</td>`}
				<td>${loc(r.source, r.source_loose)}</td>
				<td>${loc(r.target, r.target_loose)}</td>
				<td>${r.reference
					? `<span class="ip-led-ref" data-dt="${esc(r.reference.doctype)}" data-dn="${esc(r.reference.name)}">${esc(r.reference.name)}</span>
					   <div class="ip-muted" style="font-size:10.5px">${esc(r.reference.doctype)}</div>`
					: `<span class="ip-muted">${esc(r.entry_type)}</span>`}</td>
			</tr>`;
		};

		const foot = (state) => {
			const $f = $wrap.find('.ip-led-foot');
			if (state === 'loading') {
				$f.html(`<span class="ip-led-state"><span class="ip-spin ip-spin-sm"></span> ${esc(__('Loading…'))}</span>`);
			} else if (state === 'error') {
				$f.html(`<button class="ip-btn ip-btn-light ip-led-retry">${esc(__('Try again'))}</button>`);
			} else if (state === 'end' && count > PAGE) {
				$f.html(`<span class="ip-led-end">${esc(__('All {0} movement lines are shown', [count]))}</span>`);
			} else {
				$f.empty();
			}
		};

		const note = () => {
			$note.text(L.location
				? __('In and Out are relative to {0}.', [L.location_label || L.location])
				: __('{0} movement line(s)', [count + (done ? '' : '+')]));
		};

		const more = () => {
			const el = $wrap[0];
			if (!done && !loading && el.scrollHeight - el.scrollTop - el.clientHeight < 400) fetch();
		};

		const fetch = () => {
			if (loading || done) return;
			loading = true;
			const mine = token;
			foot('loading');
			this.api('get_ledger', {
				warehouse: this.scope,
				location: L.location || '',
				item_code: L.item || '',
				from_date: L.from_date || '',
				to_date: L.to_date || '',
				limit: PAGE,
				after: cursor ? JSON.stringify(cursor) : '',
			}).then((r) => {
				if (mine !== token) return;
				loading = false;
				r = r || {};
				const rows = r.rows || [];
				const focused = !!L.location;
				$wrap.find('tbody').append(rows.map((x) => row(x, focused)).join(''));
				count += rows.length;
				cursor = r.next || null;
				done = !r.has_more || !cursor;
				if (!count) {
					$wrap.html(`<div class="ip-empty-lg"><i class="fa fa-list"></i>
						<div>${esc(L.from_date || L.to_date ? __('Nothing moved in this period.') : __('Nothing has moved here yet.'))}</div></div>`);
					$note.text('');
					return;
				}
				foot(done ? 'end' : '');
				note();
				more();   // a tall window may hold more than one page
			}, () => {
				if (mine !== token) return;
				loading = false;
				foot('error');
			});
		};

		const reset = () => {
			token++;
			cursor = null; loading = false; done = false; count = 0;
			$wrap.scrollTop(0).html(head(!!L.location));
			$note.text('');
			fetch();
		};

		let raf = 0;
		$wrap.on('scroll', () => {
			if (!raf) raf = requestAnimationFrame(() => { raf = 0; more(); });
		});
		$wrap.on('click', '.ip-led-ref', (e) => {
			const $t = $(e.currentTarget);
			frappe.set_route('Form', $t.data('dt'), $t.data('dn'));
		});
		$wrap.on('click', '.ip-led-retry', () => fetch());

		// dates: an empty date means no bound on that side; a reversed range is put right
		const $from = this.$content.find('.ip-led-from');
		const $to = this.$content.find('.ip-led-to');
		$from.on('change', () => {
			L.from_date = $from.val();
			if (L.from_date && L.to_date && L.from_date > L.to_date) { L.to_date = L.from_date; $to.val(L.to_date); }
			reset();
		});
		$to.on('change', () => {
			L.to_date = $to.val();
			if (L.from_date && L.to_date && L.from_date > L.to_date) { L.from_date = L.to_date; $from.val(L.from_date); }
			reset();
		});

		// location: searched as it is typed, twenty matches at a time
		const $loc = this.$content.find('.ip-led-loc');
		const $clear = this.$content.find('.ip-led-clear');
		const aw = new Awesomplete($loc[0], {
			minChars: 0,
			maxItems: 20,
			autoFirst: true,
			list: [],
			sort: false,
			filter: () => true,
			replace: function (item) { this.input.value = item.label; },
		});
		let lt, ask = 0;
		const search = () => {
			const txt = $loc.val() === L.location_label ? '' : $loc.val();
			const mine = ++ask;
			this.api('search_ledger_locations', { txt, warehouse: this.scope }).then((list) => {
				if (mine !== ask) return;
				aw.list = (list || []).map((l) => ({ label: l.label, value: l.name }));
				aw.evaluate();
			});
		};
		const set_location = (value, label) => {
			L.location = value || '';
			L.location_label = value ? (label || value) : '';
			$clear.prop('hidden', !L.location);
			reset();
		};
		$loc.on('focus', () => search());
		$loc.on('input', () => {
			clearTimeout(lt);
			lt = setTimeout(search, 250);
			if (!$loc.val() && L.location) set_location('');
		});
		$loc.on('awesomplete-selectcomplete', (e) => {
			const o = e.originalEvent && e.originalEvent.text;
			if (o) set_location(o.value, o.label);
		});
		$loc.on('blur', () => setTimeout(() => {
			if ($loc.val() !== L.location_label) $loc.val(L.location_label);
		}, 200));
		$clear.on('click', () => { $loc.val(''); set_location(''); });

		let t;
		this.$content.find('.ip-led-item').on('input', (e) => {
			L.item = e.target.value.trim();
			clearTimeout(t); t = setTimeout(() => reset(), 300);
		});

		this.fit_explorer('.ip-ledwrap');
		reset();
	}

	// ------------------------------------------------------------------ SETTINGS
	// ------------------------------------------------------------------ LOCATION INVENTORY
	// A stocktake of a warehouse, taken location by location. An inventory is opened on a
	// warehouse; each location is counted on a sheet and posted, and is then done. The
	// inventory shows at a glance which locations are done, which are being counted, and
	// which are still waiting.
	//
	// The sheet follows Odoo's Physical Inventory: the system quantity beside a counted
	// quantity that starts blank, and the difference worked out as it is typed. Blank means
	// not counted yet, which is not the same as zero.
	render_inventory() {
		const inv = this.inv;
		// unsaved counts survive a trip to another tab
		if (inv && inv.open && inv.dirty && inv.rows) return this.paint_inventory_sheet();
		this.inv = null;
		if (this.invSession) return this.render_inventory_session();

		const esc = frappe.utils.escape_html;
		const can = this.ctx.is_preparer || this.ctx.can_manage;
		this.$content.html(`
			<div class="ip-toolbar">
				<div class="ip-inv-intro ip-muted">${esc(__('Take stock of a warehouse, location by location. Each location is counted and posted on its own, and the inventory shows which are done and which are still waiting.'))}</div>
				${can ? `<button class="ip-btn ip-btn-primary ip-ws-new"><i class="fa fa-plus"></i>${esc(__('New inventory'))}</button>` : ''}
			</div>
			<div class="ip-ws-section-title">${esc(__('Inventories'))}</div>
			<div class="ip-ws-home"><div class="ip-loading"><div class="ip-spin"></div></div></div>
			<div class="ip-ws-section-title">${esc(__('Recent counts'))}</div>
			<div class="ip-card"><div class="ip-inv-list"><div class="ip-loading"><div class="ip-spin"></div></div></div></div>`);
		this.$content.find('.ip-ws-new').on('click', () => this.inventory_start_dialog());

		this.api('inventory_home', { warehouse: this.scope }).then((d) => {
			const invs = (d && d.inventories) || [];
			const $home = this.$content.find('.ip-ws-home');
			$home.html(invs.length ? `<div class="ip-ws-grid">${invs.map((r) => {
				const total = cint(r.locations_total);
				const done = cint(r.locations_done);
				const busy = cint(r.locations_in_progress);
				const open = r.status === 'Open';
				const when = open
					? __('started {0}', [frappe.datetime.str_to_user(r.started_on)])
					: __('completed {0}', [frappe.datetime.str_to_user(r.completed_on)]);
				return `<button type="button" class="ip-ws-card" data-name="${esc(r.name)}">
					<div class="ip-ws-card-top"><b>${esc(r.name)}</b>
						<span class="ip-inv-status is-${open ? 'open' : 'completed'}">${esc(open ? __('Open') : __('Completed'))}</span></div>
					<div class="ip-ws-card-wh">${esc(r.warehouse)}</div>
					${this.inventory_bar(done, busy, total)}
					<div class="ip-ws-card-meta">${esc(__('{0} of {1} locations done', [done, total]))}${
						busy ? ' · ' + esc(__('{0} being counted', [busy])) : ''} · ${esc(when)}</div>
				</button>`;
			}).join('')}</div>`
				: `<div class="ip-ws-empty">${esc(__('No inventory yet. Start one to take stock of a warehouse, location by location.'))}</div>`);
			$home.find('.ip-ws-card').on('click', (e) => {
				this.invSession = $(e.currentTarget).data('name');
				this.render_inventory_session();
			});
			this.paint_inventory_counts(this.$content.find('.ip-inv-list'), (d && d.counts) || []);
		});
	}

	// What the stocktake found, on screen before it is a file.
	//
	// The question a stocktake is run to answer: for each item, what the shelves said,
	// what was counted, and how that sits against the stock the ERP holds. Shown first,
	// because a file you have to open to find out whether it was worth opening is a poor
	// way to ask a question — the workbook is then for keeping, sending or working in.
	inventory_differences(inventory) {
		const esc = frappe.utils.escape_html;
		const NS = 'isoft_warehouse_location_management.isoft_location_manager.transfer.';
		frappe.call({ method: NS + 'inventory_differences', args: { inventory: inventory }, freeze: true })
			.then((r) => {
				const data = (r && r.message) || {};
				const rows = data.rows || [];
				const cols = data.columns || [];
				if (!rows.length) {
					frappe.msgprint(__('Nothing has been counted in this stocktake yet.'));
					return;
				}
				// a stocktake with differences opens on them; one without opens on itself
				let only = cint(data.differences) > 0;
				let term = '';

				const d = new frappe.ui.Dialog({
					title: __('What the count found'),
					size: 'extra-large',
					fields: [{ fieldtype: 'HTML', fieldname: 'body' }],
					primary_action_label: __('Export'),
					primary_action: () => {
						const fmt = d.$wrapper.find('.ip-dif-fmt').val() || 'xlsx';
						this.download_file('download_inventory', { inventory: inventory, fmt: fmt },
							fmt === 'pdf' ? __('Building the PDF…') : __('Building the workbook…'));
					},
				});
				const $body = d.get_field('body').$wrapper;

				const shown = () => rows.filter((row) => {
					if (only && Math.abs(flt(row.difference)) < 0.000001) return false;
					if (!term) return true;
					const hay = (row.item_code + ' ' + (row.item_name || '')).toLowerCase();
					return hay.indexOf(term) !== -1;
				});

				const cell = (row, c) => (c.num
					? `<td class="ip-dif-num${c.key === 'difference' && flt(row[c.key])
						? (flt(row[c.key]) < 0 ? ' is-short' : ' is-over') : ''}${
						c.key === 'unexplained' && Math.abs(flt(row[c.key])) > 0.000001 ? ' is-odd' : ''}">${
						c.whole ? cint(row[c.key]) : format_number(row[c.key])}</td>`
					: `<td>${esc(row[c.key] || '')}</td>`);

				const paint = () => {
					const list = shown();
					$body.find('.ip-dif-rows').html(list.length
						? list.map((row) => `<tr>${cols.map((c) => cell(row, c)).join('')}</tr>`).join('')
						: `<tr><td colspan="${cols.length}" class="ip-dif-none">${esc(term
							? __('No item here matches that.')
							: __('Every item counted agrees with what the shelf said.'))}</td></tr>`);
					$body.find('.ip-dif-count').text(__('{0} of {1} items', [list.length, rows.length]));
				};

				$body.html(`
					<div class="ip-difform">
						<div class="ip-dif-facts">
							${(data.figures || []).map((f) => `<div><span>${esc(f.label)}</span><b>${
								f.fmt === '#,##0' ? cint(f.value)
									: (f.fmt === '0.0%' ? (flt(f.value) * 100).toFixed(1) + '%'
										: format_number(f.value))}</b></div>`).join('')}
						</div>
						<div class="ip-dif-tools">
							<label class="ip-toggle"><input type="checkbox" class="ip-dif-only"${
								only ? ' checked' : ''}> ${esc(__('Only the differences'))}</label>
							<div class="ip-search ip-dif-searchbox"><i class="fa fa-search"></i>
								<input class="ip-input ip-dif-find" autocomplete="off"
									placeholder="${esc(__('Find an item…'))}"></div>
							<span class="ip-dif-count ip-muted"></span>
							<span class="ip-sel ip-dif-fmtwrap"><select class="ip-input ip-dif-fmt">
								<option value="xlsx">${esc(__('Excel'))}</option>
								<option value="pdf">${esc(__('PDF'))}</option>
							</select><i class="fa fa-angle-down"></i></span>
						</div>
						<div class="ip-dif-scroll">
							<table class="ip-table ip-dif-table">
								<thead><tr>${cols.map((c) => `<th${c.num ? ' class="ip-dif-num"' : ''}>${
									esc(c.label)}</th>`).join('')}</tr></thead>
								<tbody class="ip-dif-rows"></tbody>
							</table>
						</div>
						<div class="ip-dif-note">${esc(__(
							'ERP stock = counted + on shelves not counted + not put away + unexplained. '
							+ 'The last one should be nothing: anything there moved while the counting was going on.'))}</div>
					</div>`);

				$body.find('.ip-dif-only').on('change', (e) => { only = e.target.checked; paint(); });
				$body.find('.ip-dif-find').on('input', (e) => {
					term = (e.target.value || '').trim().toLowerCase();
					paint();
				});
				paint();
				d.show();
			});
	}

	inventory_bar(done, busy, total, big) {
		const pct = (n) => (total ? Math.round((n / total) * 1000) / 10 : 0);
		return `<div class="ip-ws-bar${big ? ' is-big' : ''}" role="img"
			aria-label="${frappe.utils.escape_html(__('{0} of {1} done', [done, total]))}">
			<span class="is-done" style="width:${pct(done)}%"></span><span class="is-progress" style="width:${pct(busy)}%"></span></div>`;
	}

	inventory_signed(v) {
		v = flt(v);
		if (Math.abs(v) < 1e-9) return '<span class="ip-inv-zero">0</span>';
		return `<span class="${v > 0 ? 'ip-inv-plus' : 'ip-inv-minus'}">${v > 0 ? '+' : '−'}${format_number(Math.abs(v))}</span>`;
	}

	paint_inventory_counts($list, rows) {
		const esc = frappe.utils.escape_html;
		if (!rows.length) {
			$list.html(`<div class="ip-empty-lg"><i class="fa fa-check-square-o"></i>${esc(__('No counts yet.'))}</div>`);
			return;
		}
		const status = (r) => r.docstatus === 1 ? ['posted', __('Posted')]
			: r.docstatus === 2 ? ['cancelled', __('Cancelled')] : ['draft', __('Draft')];
		$list.html(`<div class="ip-inv-tablewrap"><table class="ip-table"><thead><tr>
				<th>${esc(__('Count'))}</th><th>${esc(__('Location'))}</th><th>${esc(__('Warehouse'))}</th>
				<th>${esc(__('Date'))}</th><th class="ip-inv-num">${esc(__('Counted'))}</th>
				<th class="ip-inv-num">${esc(__('Differences'))}</th><th class="ip-inv-num">${esc(__('Net units'))}</th>
				<th>${esc(__('Status'))}</th></tr></thead><tbody>${rows.map((r) => {
					const st = status(r);
					return `<tr class="ip-inv-open" data-name="${esc(r.name)}">
						<td><b>${esc(r.name)}</b></td>
						<td>${esc(r.location_code || '')}</td>
						<td class="ip-muted">${esc(r.warehouse || '')}</td>
						<td>${esc(frappe.datetime.str_to_user(r.posting_date) || '')}</td>
						<td class="ip-inv-num">${cint(r.counted_lines)}</td>
						<td class="ip-inv-num">${cint(r.difference_lines)}</td>
						<td class="ip-inv-num">${this.inventory_signed(r.net_difference)}</td>
						<td><span class="ip-inv-status is-${st[0]}">${esc(st[1])}</span></td></tr>`;
				}).join('')}</tbody></table></div>`);
		$list.find('.ip-inv-open').on('click', (e) => {
			this.inv = { open: true, name: $(e.currentTarget).data('name') };
			this.render_inventory_sheet();
		});
	}

	inventory_start_dialog() {
		const esc = frappe.utils.escape_html;
		this.api('inventory_warehouses').then((whs) => {
			whs = whs || [];
			if (!whs.length) {
				frappe.msgprint(__('There is no warehouse to take stock of here. A warehouse has to be enabled and have locations.'));
				return;
			}
			const d = new frappe.ui.Dialog({
				title: __('Take stock of which warehouse?'),
				fields: [{ fieldtype: 'HTML', fieldname: 'list' }],
			});
			const $list = d.fields_dict.list.$wrapper;
			$list.html(`<div class="ip-inv-pick">${whs.map((w) => `
				<button type="button" class="ip-inv-pickrow" data-wh="${esc(w.warehouse)}" data-open="${esc(w.open_inventory || '')}">
					<b>${esc(w.warehouse)}</b>
					<span class="ip-inv-pickmeta">${esc(__('{0} location(s)', [cint(w.locations)]))}<br>${esc(w.open_inventory
						? __('{0} is open — carry on with it', [w.open_inventory]) : __('no inventory open'))}</span>
				</button>`).join('')}</div>`);
			$list.on('click', '.ip-inv-pickrow', (e) => {
				const $b = $(e.currentTarget);
				const open = String($b.attr('data-open') || '');
				const warehouse = $b.attr('data-wh');
				// Close first, and once only. Bootstrap ignores hide() while the dialog is still
				// animating open, so a quick click — or a quick answer — used to leave it stuck
				// on screen over everything that came after. If it is mid-animation, it closes
				// the moment the animation ends.
				$list.find('.ip-inv-pickrow').prop('disabled', true);
				d.$wrapper.one('shown.bs.modal', () => d.hide());
				d.hide();
				if (open) {
					this.invSession = open;
					this.render_inventory_session();
					return;
				}
				this.api('inventory_start', { warehouse: warehouse }).then((r) => {
					frappe.show_alert({ message: __('{0} started', [r.name]), indicator: 'green' });
					this.invSession = r.name;
					this.render_inventory_session();
				});
			});
			d.show();
		});
	}

	render_inventory_session() {
		this.$content.html('<div class="ip-loading"><div class="ip-spin"></div></div>');
		this.api('inventory_session', { name: this.invSession })
			.then((s) => {
				this.invSessionData = s;
				this.paint_inventory_session();
			})
			.fail(() => {
				this.invSession = null;
				this.render_inventory();
			});
	}

	paint_inventory_session() {
		const esc = frappe.utils.escape_html;
		const s = this.invSessionData;
		const h = s.head;
		const p = s.progress;
		const open = h.status === 'Open';
		const filter = this.invFilter || 'all';
		const labels = { waiting: __('Waiting'), progress: __('Being counted'), done: __('Done') };
		const icons = { waiting: 'fa-circle-o', progress: 'fa-pencil', done: 'fa-check-circle' };
		const when = (v) => frappe.datetime.str_to_user(v) || '';

		this.$content.html(`
			<div class="ip-inv-head">
				<button class="ip-btn ip-btn-light ip-ws-back"><i class="fa fa-arrow-left"></i>${esc(__('Inventories'))}</button>
				<div class="ip-inv-title">
					<div class="ip-inv-loc">${esc(h.warehouse)} <span class="ip-inv-status is-${open ? 'open' : 'completed'}">${esc(open ? __('Open') : __('Completed'))}</span></div>
					<div class="ip-muted ip-inv-sub">${esc(h.name)} · ${esc(__('started {0} by {1}', [when(h.started_on), h.started_by || '']))}${
						!open && h.completed_on ? ' · ' + esc(__('completed {0}', [when(h.completed_on)])) : ''}</div>
				</div>
				<div class="ip-inv-actions">
					${s.can_manage && open ? `<button class="ip-btn ip-btn-primary ip-ws-complete"><i class="fa fa-flag-checkered"></i>${esc(__('Complete inventory'))}</button>` : ''}
					${s.can_manage && !open ? `<button class="ip-btn ip-btn-light ip-ws-reopen"><i class="fa fa-undo"></i>${esc(__('Reopen'))}</button>` : ''}
					${cint(s.counts) ? `<button class="ip-btn ip-btn-light ip-ws-diff" title="${esc(
							__('What the count found, item by item, against the stock the ERP holds'))}"><i
							class="fa fa-balance-scale"></i>${esc(__('Differences'))}</button>` : ''}
				</div>
			</div>
			<div class="ip-ws-progress">
				${this.inventory_bar(p.done, p.in_progress, p.total, true)}
				<div class="ip-ws-legend">
					<span><span class="ip-ws-dot is-done"></span><b>${cint(p.done)}</b>${esc(__('done'))}</span>
					<span><span class="ip-ws-dot is-progress"></span><b>${cint(p.in_progress)}</b>${esc(__('being counted'))}</span>
					<span><span class="ip-ws-dot"></span><b>${cint(p.waiting)}</b>${esc(__('waiting'))}</span>
					<span><b>${cint(p.total)}</b>${esc(__('locations'))}</span>
					<span><b>${cint(p.difference_lines)}</b>${esc(__('lines with a difference'))}</span>
				</div>
			</div>
			<div class="ip-toolbar">
				<div class="ip-ws-chips">${[
					['all', __('All'), p.total], ['waiting', __('Waiting'), p.waiting],
					['progress', __('Being counted'), p.in_progress], ['done', __('Done'), p.done],
				].map((c) => `<button type="button" class="ip-ws-chip${filter === c[0] ? ' on' : ''}" data-f="${c[0]}">${esc(c[1])}<span>${cint(c[2])}</span></button>`).join('')}</div>
				<div class="ip-search"><i class="fa fa-search"></i>
					<input class="ip-input ip-ws-search" placeholder="${esc(__('Find a location…'))}" value="${esc(this.invSearch || '')}"></div>
			</div>
			<div class="ip-ws-board"></div>`);

		const $c = this.$content;
		const $board = $c.find('.ip-ws-board');
		const meta_of = (l) => {
			if (l.state === 'done') {
				let m = !l.counted_lines ? __('confirmed empty')
					: (l.difference_lines ? __('{0} line(s) differ', [l.difference_lines]) : __('everything matched'));
				if (l.counted_by) m += ' · ' + l.counted_by;
				return m;
			}
			if (l.state === 'progress') return __('draft') + (l.counted_by ? ' · ' + l.counted_by : '');
			return l.items ? __('{0} item(s) to count', [l.items]) : __('empty — confirm it');
		};

		const paint_board = () => {
			const q = (this.invSearch || '').trim().toLowerCase();
			const f = this.invFilter || 'all';
			const rows = (s.locations || []).filter((l) => (f === 'all' || l.state === f)
				&& (!q || [l.location_code, l.location_name, l.zone_label]
					.some((v) => String(v || '').toLowerCase().indexOf(q) !== -1)));
			if (!rows.length) {
				$board.html(`<div class="ip-ws-nomatch">${esc(__('No location matches.'))}</div>`);
				return;
			}
			// grouped by zone, keeping the order the locations arrive in
			const groups = [];
			const index = {};
			rows.forEach((l) => {
				const key = l.zone || '';
				if (!(key in index)) {
					index[key] = groups.length;
					groups.push({ key: key, label: key ? (l.zone_label || key) : __('Not in a zone'), rows: [] });
				}
				groups[index[key]].rows.push(l);
			});
			groups.sort((a, b) => ((a.key ? 0 : 1) - (b.key ? 0 : 1))
				|| String(a.label).localeCompare(String(b.label), undefined, { numeric: true }));
			const titled = groups.length > 1 || !!groups[0].key;
			$board.html(groups.map((g) => `
				${titled ? `<div class="ip-ws-zone">${esc(g.label)} · ${g.rows.length}</div>` : ''}
				<div class="ip-ws-locs">${g.rows.map((l) => `
					<button type="button" class="ip-ws-loc is-${l.state}" data-location="${esc(l.location)}"${open || l.count ? '' : ' disabled'}>
						<span class="ip-ws-loc-code">${esc(l.location_code)}</span>
						<span class="ip-ws-loc-state"><i class="fa ${icons[l.state]}"></i> ${esc(labels[l.state])}</span>
						<span class="ip-ws-loc-meta">${esc(meta_of(l))}</span>
					</button>`).join('')}</div>`).join(''));
		};
		paint_board();

		$c.find('.ip-ws-back').on('click', () => {
			this.invSession = null;
			this.invSessionData = null;
			this.render_inventory();
		});
		$c.find('.ip-ws-chip').on('click', (e) => {
			this.invFilter = String($(e.currentTarget).attr('data-f'));
			$c.find('.ip-ws-chip').removeClass('on');
			$(e.currentTarget).addClass('on');
			paint_board();
		});
		let t;
		$c.find('.ip-ws-search').on('input', (e) => {
			this.invSearch = e.target.value;
			clearTimeout(t);
			t = setTimeout(paint_board, 120);
		});
		$board.on('click', '.ip-ws-loc', (e) => {
			const loc = (s.locations || []).find((l) => l.location === String($(e.currentTarget).attr('data-location')));
			if (!loc) return;
			this.inv = loc.count
				? { open: true, name: loc.count }
				: { open: true, location: loc.location, inventory: h.name };
			this.render_inventory_sheet();
		});
		$c.find('.ip-ws-complete').on('click', () => {
			if (p.in_progress) {
				frappe.msgprint(__('{0} location(s) are still being counted. Post or discard those counts before completing the inventory.', [p.in_progress]));
				return;
			}
			const lines = [__('{0} of {1} locations are done.', [p.done, p.total])];
			if (p.waiting) lines.push(__('{0} location(s) were never counted and stay exactly as they are.', [p.waiting]));
			lines.push(__('A completed inventory takes no more counts until it is reopened.'));
			frappe.confirm(lines.map((x) => `<p>${esc(x)}</p>`).join(''), () => {
				this.api('inventory_complete', { name: h.name }).then((r) => {
					frappe.show_alert({ message: __('{0} completed', [h.name]), indicator: 'green' });
					this.invSessionData = r;
					this.paint_inventory_session();
				});
			});
		});
		$c.find('.ip-ws-diff').on('click', () => this.inventory_differences(h.name));
		$c.find('.ip-ws-reopen').on('click', () => {
			frappe.confirm(__('Reopen {0}? Its waiting locations can then be counted.', [h.name]), () => {
				this.api('inventory_reopen', { name: h.name }).then((r) => {
					this.invSessionData = r;
					this.paint_inventory_session();
				});
			});
		});
	}

	render_inventory_sheet() {
		const inv = this.inv;
		this.$content.html('<div class="ip-loading"><div class="ip-spin"></div></div>');
		const args = inv.name ? { name: inv.name } : { location: inv.location, inventory: inv.inventory || '' };
		this.api('inventory_sheet', args)
			.then((s) => {
				inv.head = s.head;
				inv.rows = s.rows || [];
				inv.name = s.head.name;
				inv.inventory = s.head.inventory || inv.inventory || null;
				inv.dirty = false;
				this.paint_inventory_sheet();
			})
			.fail(() => {
				this.inv = null;
				this.render_inventory();
			});
	}

	paint_inventory_sheet() {
		const esc = frappe.utils.escape_html;
		const inv = this.inv;
		const h = inv.head;
		const editable = h.docstatus === 0;
		const st = h.docstatus === 1 ? ['posted', __('Posted')]
			: h.docstatus === 2 ? ['cancelled', __('Cancelled')] : ['draft', h.name ? __('Draft') : __('New')];
		const link = (dt, dn) => frappe.utils.get_form_link(dt, dn, true);
		const usable_count = () => inv.rows.filter((r) => !r.unsupported).length;
		const post_label = () => (usable_count() ? __('Post count') : __('Confirm empty'));

		this.$content.html(`
			<div class="ip-inv-head">
				<button class="ip-btn ip-btn-light ip-inv-back"><i class="fa fa-arrow-left"></i>${esc(h.inventory ? __('Inventory') : __('Counts'))}</button>
				<div class="ip-inv-title">
					<div class="ip-inv-loc">${esc(h.location_code)} <span class="ip-inv-status is-${st[0]}">${esc(st[1])}</span></div>
					<div class="ip-muted ip-inv-sub">${esc(h.warehouse)}${h.inventory ? ' · ' + esc(h.inventory) : ''}${h.name ? ' · ' + esc(h.name) : ''}</div>
				</div>
				<div class="ip-inv-actions">
					${editable ? `
						<button class="ip-btn ip-btn-light ip-inv-fill" title="${esc(__('Mark every uncounted line as matching the system'))}"><i class="fa fa-check-circle-o"></i>${esc(__('Uncounted match'))}</button>
						<button class="ip-btn ip-btn-light ip-inv-save"><i class="fa fa-save"></i>${esc(__('Save draft'))}</button>
						<button class="ip-btn ip-btn-primary ip-inv-post"><i class="fa fa-check"></i><span>${esc(post_label())}</span></button>` : ''}
					${editable && h.name ? `<button class="ip-btn ip-btn-ghost ip-inv-discard"><i class="fa fa-trash"></i>${esc(__('Discard'))}</button>` : ''}
					${h.docstatus === 1 ? `<button class="ip-btn ip-btn-ghost ip-inv-cancel"><i class="fa fa-undo"></i>${esc(__('Cancel count'))}</button>` : ''}
				</div>
			</div>
			${editable && h.inventory_status === 'Completed' ? `<div class="ip-inv-note is-warn">${esc(__(
				'{0} is completed, so this count cannot be posted until the inventory is reopened.', [h.inventory]))}</div>` : ''}
			${editable && (h.other_drafts || []).length ? `<div class="ip-inv-note is-warn">${esc(__(
				'This location is also being counted on {0}. Whichever is posted second is taken against the stock the first one left.',
				[h.other_drafts.join(', ')]))}</div>` : ''}
			${h.docstatus === 1 ? `<div class="ip-inv-note is-done">${h.stock_reconciliation
				? __('Posted as {0}, with the location moved by {1}.', [link('Stock Reconciliation', h.stock_reconciliation), link('Location Stock Movement', h.location_movement)])
				: esc(inv.rows.length
					? __('Posted. Everything counted matched the system, so nothing was adjusted.')
					: __('Posted: confirmed empty.'))}</div>` : ''}
			${h.docstatus === 2 ? `<div class="ip-inv-note">${esc(__('Cancelled. Its reconciliation and movement were cancelled with it.'))}</div>` : ''}
			<div class="ip-inv-summary"></div>
			${editable ? `<div class="ip-search ip-inv-scan"><i class="fa fa-barcode"></i>
				<input class="ip-input ip-inv-scan-in" autocomplete="off"
					placeholder="${esc(__('Scan a barcode or type an item code, then Enter'))}"></div>` : ''}
			<div class="ip-card ip-inv-card"><div class="ip-inv-tablewrap">
				<table class="ip-table ip-inv-table"><thead><tr>
					<th>${esc(__('Item'))}</th>
					<th class="ip-inv-num">${esc(__('System'))}</th>
					<th class="ip-inv-num">${esc(__('Counted'))}</th>
					<th class="ip-inv-num">${esc(__('Difference'))}</th>
					<th></th>
				</tr></thead><tbody></tbody></table>
			</div></div>`);

		const $c = this.$content;
		const $tbody = $c.find('.ip-inv-table tbody');
		const $summary = $c.find('.ip-inv-summary');
		const $scan = $c.find('.ip-inv-scan-in');
		const diff_of = (r) => flt(r.counted_qty) - flt(r.system_qty);
		const moved_of = (r) => !!r.is_counted && Math.abs(flt(r.current_qty) - flt(r.system_qty)) > 1e-6;
		const sys_html = (r) => `${format_number(r.system_qty)} <span class="ip-muted ip-inv-uom">${esc(r.stock_uom || '')}</span>`;
		// Typing a count means counting now, so the line is taken against today's quantity.
		const rebase = ($tr, r) => {
			if (Math.abs(flt(r.current_qty) - flt(r.system_qty)) <= 1e-6) return;
			r.system_qty = flt(r.current_qty);
			$tr.removeClass('is-moved').find('.ip-inv-moved').remove();
			$tr.find('.ip-inv-sys').html(sys_html(r));
		};
		const why = {
			serial: __('tracked by serial number — count it with a Stock Reconciliation'),
			batch: __('tracked by batch — count it with a Stock Reconciliation'),
			not_stock: __('not a stock item'),
		};

		const diff_html = (r) => {
			if (!r.is_counted) return `<span class="ip-muted">${esc(__('not counted'))}</span>`;
			const d = diff_of(r);
			if (Math.abs(d) < 1e-9) return `<span class="ip-inv-zero">${esc(__('matches'))}</span>`;
			return this.inventory_signed(d);
		};

		const row_html = (r, i) => {
			const locked = !editable || !!r.unsupported;
			const moved = moved_of(r);
			return `<tr data-i="${i}" class="${r.is_counted ? 'is-counted' : ''}${r.unsupported ? ' is-locked' : ''}${moved ? ' is-moved' : ''}">
				<td><div class="ip-inv-code">${esc(r.item_code)}</div>
					<div class="ip-muted ip-inv-name">${esc(r.item_name || '')}${r.unsupported ? ' · ' + esc(why[r.unsupported]) : ''}</div>
					${moved ? `<div class="ip-inv-moved">${esc(__('Stock moved since this was counted: now {0}. Count it again.', [format_number(r.current_qty)]))}</div>` : ''}</td>
				<td class="ip-inv-num ip-inv-sys">${sys_html(r)}</td>
				<td class="ip-inv-num"><input type="number" inputmode="decimal" min="0" step="any"
					class="ip-input ip-inv-in" placeholder="—" value="${r.is_counted ? flt(r.counted_qty) : ''}"${locked ? ' disabled' : ''}></td>
				<td class="ip-inv-num ip-inv-diff">${diff_html(r)}</td>
				<td class="ip-inv-rowact">${locked ? '' : `
					<button type="button" class="ip-inv-eq" title="${esc(__('Counted matches the system'))}">=</button>
					<button type="button" class="ip-inv-clr" title="${esc(__('Not counted'))}">&times;</button>`}</td>
			</tr>`;
		};

		const summarise = () => {
			const usable = inv.rows.filter((r) => !r.unsupported);
			const counted = usable.filter((r) => r.is_counted);
			const differ = counted.filter((r) => Math.abs(diff_of(r)) > 1e-9);
			const found = differ.filter((r) => diff_of(r) > 0).length;
			const net = counted.reduce((a, r) => a + diff_of(r), 0);
			$summary.html(`
				<div class="ip-inv-stat"><span>${esc(__('Counted'))}</span><b>${counted.length} / ${usable.length}</b></div>
				<div class="ip-inv-stat"><span>${esc(__('Differences'))}</span><b>${differ.length}</b></div>
				<div class="ip-inv-stat"><span>${esc(__('More than expected'))}</span><b class="${found ? 'ip-inv-plus' : ''}">${found}</b></div>
				<div class="ip-inv-stat"><span>${esc(__('Less than expected'))}</span><b class="${differ.length - found ? 'ip-inv-minus' : ''}">${differ.length - found}</b></div>
				<div class="ip-inv-stat"><span>${esc(__('Net units'))}</span><b>${this.inventory_signed(net)}</b></div>`);
		};

		const paint_rows = () => {
			if (!inv.rows.length) {
				const empty = !editable ? __('Confirmed empty.')
					: h.inventory
						? __('Nothing is recorded on this location. If you find something, scan it to add it; otherwise confirm the location is empty.')
						: __('Nothing is recorded on this location. Scan or type what you find to add it.');
				$tbody.html(`<tr><td colspan="5" class="ip-muted ip-inv-empty">${esc(empty)}</td></tr>`);
				return;
			}
			$tbody.html(inv.rows.map(row_html).join(''));
		};

		const refresh_row = ($tr, r) => {
			$tr.toggleClass('is-counted', !!r.is_counted);
			$tr.find('.ip-inv-diff').html(diff_html(r));
			summarise();
		};

		const focus_row = (k) => {
			const $tr = $tbody.find(`tr[data-i="${k}"]`);
			$tbody.find('tr.is-hit').removeClass('is-hit');
			$tr.addClass('is-hit');
			if ($tr[0] && $tr[0].scrollIntoView) $tr[0].scrollIntoView({ block: 'center' });
			$tr.find('.ip-inv-in').focus().select();
		};

		paint_rows();
		summarise();

		// Leaving and cancelling apply to every sheet, posted or not, so they are bound before
		// the return below that skips what only a draft can do.
		$c.find('.ip-inv-back').on('click', () => {
			const leave = () => {
				this.inv = null;
				this.render_inventory();
			};
			if (inv.dirty) frappe.confirm(__('Leave without saving? The quantities entered since the last save will be lost.'), leave);
			else leave();
		});

		$c.find('.ip-inv-cancel').on('click', () => {
			frappe.confirm(__('Cancel {0}? Its Stock Reconciliation and location movement are cancelled with it, and the location goes back to what it held before the count.', [h.name]), () => {
				const $btn = $c.find('.ip-inv-cancel').prop('disabled', true);
				this.api('inventory_cancel', { name: h.name })
					.then(() => {
						frappe.show_alert({ message: __('{0} cancelled', [h.name]), indicator: 'orange' });
						this.inv = { open: true, name: h.name };
						this.render_inventory_sheet();
					})
					.always(() => $btn.prop('disabled', false));
			});
		});

		if (!editable) return;

		$tbody.on('input', '.ip-inv-in', (e) => {
			const $tr = $(e.currentTarget).closest('tr');
			const r = inv.rows[cint($tr.data('i'))];
			const raw = e.currentTarget.value;
			rebase($tr, r);
			if (raw === '' || flt(raw) < 0) {
				r.is_counted = 0;
				r.counted_qty = 0;
			} else {
				r.is_counted = 1;
				r.counted_qty = flt(raw);
			}
			inv.dirty = true;
			refresh_row($tr, r);
		});

		// Enter walks down the sheet, so a count can be typed without touching the mouse
		$tbody.on('keydown', '.ip-inv-in', (e) => {
			if (e.key !== 'Enter') return;
			e.preventDefault();
			const $all = $tbody.find('.ip-inv-in:not(:disabled)');
			const $next = $all.eq($all.index(e.currentTarget) + 1);
			if ($next.length) $next.focus().select();
			else $scan.focus();
		});

		$tbody.on('click', '.ip-inv-eq', (e) => {
			const $tr = $(e.currentTarget).closest('tr');
			const r = inv.rows[cint($tr.data('i'))];
			rebase($tr, r);
			r.is_counted = 1;
			r.counted_qty = flt(r.system_qty);
			$tr.find('.ip-inv-in').val(flt(r.system_qty));
			inv.dirty = true;
			refresh_row($tr, r);
		});

		$tbody.on('click', '.ip-inv-clr', (e) => {
			const $tr = $(e.currentTarget).closest('tr');
			const r = inv.rows[cint($tr.data('i'))];
			rebase($tr, r);
			r.is_counted = 0;
			r.counted_qty = 0;
			$tr.find('.ip-inv-in').val('');
			inv.dirty = true;
			refresh_row($tr, r);
		});

		$scan.on('keydown', (e) => {
			if (e.key !== 'Enter') return;
			e.preventDefault();
			const value = $scan.val().trim();
			if (!value) return;
			const k = inv.rows.findIndex((r) => String(r.item_code).toLowerCase() === value.toLowerCase());
			if (k !== -1) {
				$scan.val('');
				focus_row(k);
				return;
			}
			this.api('inventory_find_item', { location: h.location, value: value }).then((row) => {
				if (!row) {
					frappe.show_alert({ message: __('No item matches {0}.', [value]), indicator: 'red' });
					return;
				}
				$scan.val('');
				const j = inv.rows.findIndex((r) => r.item_code === row.item_code);
				if (j !== -1) {
					focus_row(j);
					return;
				}
				if (row.unsupported) {
					frappe.msgprint(__('{0} is {1}.', [row.item_code, why[row.unsupported]]));
					return;
				}
				inv.rows.push(row);
				inv.dirty = true;
				paint_rows();
				summarise();
				$c.find('.ip-inv-post span').text(post_label());
				focus_row(inv.rows.length - 1);
				frappe.show_alert({ message: __('{0} was not expected on this location — added to the count.', [row.item_code]), indicator: 'orange' });
			});
		});

		const payload = () => ({
			data: JSON.stringify({
				name: inv.name,
				location: h.location,
				inventory: h.inventory || inv.inventory || null,
				rows: inv.rows.filter((r) => !r.unsupported).map((r) => ({
					item_code: r.item_code,
					is_counted: r.is_counted ? 1 : 0,
					counted_qty: r.is_counted ? flt(r.counted_qty) : 0,
					// what this sheet showed when the line was counted; checked again at posting
					system_qty: r.is_counted ? flt(r.system_qty) : 0,
				})),
			}),
		});
		const busy = (on) => $c.find('.ip-inv-actions .ip-btn').prop('disabled', on);

		$c.find('.ip-inv-fill').on('click', () => {
			const open = inv.rows.filter((r) => !r.unsupported && !r.is_counted);
			if (!open.length) {
				frappe.show_alert({ message: __('Every line is already counted.'), indicator: 'blue' });
				return;
			}
			frappe.confirm(__('Mark the {0} uncounted line(s) as matching the system? Only do this for items you have actually checked.', [open.length]), () => {
				open.forEach((r) => {
					r.system_qty = flt(r.current_qty);
					r.is_counted = 1;
					r.counted_qty = flt(r.system_qty);
				});
				inv.dirty = true;
				paint_rows();
				summarise();
			});
		});

		$c.find('.ip-inv-save').on('click', () => {
			busy(true);
			this.api('inventory_save', payload())
				.then((s) => {
					inv.head = s.head;
					inv.rows = s.rows || [];
					inv.name = s.head.name;
					inv.inventory = s.head.inventory || inv.inventory || null;
					inv.dirty = false;
					frappe.show_alert({ message: __('Draft saved'), indicator: 'green' });
					this.paint_inventory_sheet();
				})
				.always(() => busy(false));
		});

		$c.find('.ip-inv-post').on('click', () => {
			const usable = inv.rows.filter((r) => !r.unsupported);
			const counted = usable.filter((r) => r.is_counted);
			const empty = !usable.length;
			if (!empty && !counted.length) {
				frappe.msgprint(__('Nothing has been counted yet. Enter a quantity on at least one line.'));
				return;
			}
			if (!empty && h.inventory && counted.length < usable.length) {
				frappe.msgprint(__('Count every line before marking {0} done — {1} still blank. Use Uncounted match for the lines that agree with the system.', [h.location_code, usable.length - counted.length]));
				return;
			}
			const stale = counted.filter(moved_of);
			if (stale.length) {
				frappe.msgprint(__('Stock moved on {0} line(s) after they were counted. They are marked on the sheet — count them again before posting.', [stale.length]));
				return;
			}
			const differ = counted.filter((r) => Math.abs(diff_of(r)) > 1e-9).length;
			const left = usable.length - counted.length;
			const message = empty
				? `<p>${esc(h.inventory
					? __('Nothing is on {0}. Confirm it is empty and mark it done?', [h.location_code])
					: __('Nothing is on {0}. Confirm it is empty?', [h.location_code]))}</p>`
				: [
					__('{0} line(s) counted, {1} with a difference.', [counted.length, differ]),
					differ
						? __('A Stock Reconciliation will be created and submitted for the difference, valued at the rate the stock already carries.')
						: __('Everything counted matches the system, so nothing will be adjusted.'),
					left ? __('{0} line(s) not counted are left exactly as they are.', [left]) : '',
				].filter(Boolean).map((x) => `<p>${esc(x)}</p>`).join('');
			frappe.confirm(message, () => {
				busy(true);
				this.api('inventory_submit', payload())
					.then((res) => {
						if (h.inventory) {
							// back to the stocktake, where this location now shows as done
							frappe.show_alert({
								message: __('{0} done', [h.location_code]) + (res.stock_reconciliation ? ' · ' + res.stock_reconciliation : ''),
								indicator: 'green',
							});
							this.inv = null;
							this.invSession = h.inventory;
							this.render_inventory();
							return;
						}
						frappe.show_alert({
							message: res.stock_reconciliation
								? __('Count posted as {0}', [res.stock_reconciliation])
								: __('Count posted — nothing to adjust'),
							indicator: 'green',
						});
						// the sheet already holds what was posted, so it is shown without a fetch
						inv.name = res.name;
						inv.dirty = false;
						inv.head = Object.assign({}, h, {
							name: res.name, docstatus: 1, other_drafts: [],
							stock_reconciliation: res.stock_reconciliation,
							location_movement: res.location_movement,
						});
						inv.rows.forEach((r) => { r.current_qty = r.system_qty; });
						this.paint_inventory_sheet();
					})
					.always(() => busy(false));
			});
		});

		$c.find('.ip-inv-discard').on('click', () => {
			frappe.confirm(__('Discard this draft count?'), () => {
				this.api('inventory_discard', { name: h.name }).then(() => {
					this.inv = null;
					this.render_inventory();
				});
			});
		});
	}

	render_settings() {
		this.api('get_settings').then((s) => {
			const val_opts = ['Block', 'Warn', 'Off'].map((v) =>
				`<option value="${v}" ${v === s.stock_validation ? 'selected' : ''}>${v}</option>`).join('');
			this.$content.html(`
				<div class="ip-card ip-fade" style="--i:0"><div class="ip-card-head"><h3>General</h3></div>
					<div class="ip-form-grid">
						<label>Real-Stock Validation<select id="ip-validation" class="ip-input">${val_opts}</select></label>
						<label>Default Warehouse<select id="ip-warehouse" class="ip-input">${this.warehouse_options(s.default_warehouse, '— none —')}</select></label>
					</div>
					<div class="ip-muted" style="font-size:12px;margin-top:6px">${__('Light / dark mode follows your Frappe theme setting.')}</div></div>
				<div class="ip-card ip-fade" style="--i:1"><div class="ip-card-head"><h3>${__('Where locations apply')}</h3></div>
					<div class="ip-muted" style="font-size:12px;margin-bottom:10px">${__(
						'Each of these is on or off for the whole site — never per item or per location.')}</div>
					${this._switches([
						['enabled', __('Isoft Location Manager is on'),
						 __('Switched off, nothing here asks anything of anyone. No location fields, no resolution, no ledger.')],
						['enable_stock_entry', __('Stock Entry'), __('Issues, receipts and transfers.')],
						['enable_delivery_note', __('Delivery Note and Sales Invoice'), __('Anything that ships goods.')],
						['enable_pos', __('POS Awesome'), __('The till.')],
						['enable_purchase', __('Purchase Receipt and Purchase Invoice'), __('Goods arriving from a supplier.')],
					], s)}
				</div>

				<div class="ip-card ip-fade" style="--i:2"><div class="ip-card-head"><h3>${__('How locations are decided')}</h3></div>
					${this._switches([
						['auto_resolve_locations', __('Work out where stock leaves from'),
						 __('Outgoing lines settle themselves, so nobody is asked to name a location that has only one answer.')],
						['ask_when_ambiguous', __('Ask which location when there is a choice'),
						 __('When several locations could supply a line and the item names none of them as its pick location, leave it blank for somebody to choose. A line with only one answer is still filled in. Switched off, the highest-priority location is taken.')],
						['allow_location_on_in', __('Let arrivals be put away on the document'),
						 __('Switched off, arriving stock always lands in unassigned — whatever the document says — for a location manager to distribute here afterwards. The location column disappears from receipts and the Stock Entry target side.')],
						['allow_pick_from_unassigned', __('Allow picking from unassigned stock'),
						 __('Unassigned stock counts as somewhere goods can be taken from. Switched off, stock has to be put away before it can be sold or issued.')],
						['require_location_on_out', __('Require a location when stock leaves'),
						 __('Every unit of an outgoing line has to be traceable to a location, or the document is refused. It does not matter how many locations the item is in — one or five, both pass. While picking from unassigned is allowed this rarely bites, because unassigned counts; it is the switch above that decides whether it does.')],
					], s)}
				</div>

				<div class="ip-card ip-fade" style="--i:3"><div class="ip-card-head"><h3>${__('Lines that have run to zero')}</h3></div>
					<div class="ip-muted" style="font-size:12px;margin-bottom:10px">${__(
						'When the last unit leaves a location, the line can stay at zero or go.')}</div>
					${this._switches([
						['remove_empty_lines', __('Remove the item from the location when it reaches zero'),
						 __('A line left at zero remembers that the item belongs on that shelf, which is why it is kept by default. Switched on, it goes the moment the last unit leaves — and the zero lines already there are cleared when these settings are saved.')],
						['show_empty_lines', __('Show items with no quantity on the board'),
						 __('Only matters while the switch above is off. It decides whether those zero lines appear on the Locations board or are kept out of the way — the stock is the same either way.')],
					], s)}
				</div>

				<div class="ip-card ip-fade" style="--i:4"><div class="ip-card-head"><h3>Enabled Warehouses</h3></div>
					<div class="ip-muted" style="font-size:12px;margin-bottom:8px">${__('Only these warehouses (and their children) are used by Isoft Location Manager. Leave empty to enable all.')}</div>
					<div class="ip-access-note">
						<b>${__('Who can use Isoft Location Manager')}</b> ${__('is the Location Manager role, assigned on the User like any other role. Everyone else keeps working normally: locations still appear on the documents they already use.')}<br>
						<b>${__('What they see')}</b> ${__('is their User Permissions for Warehouse, narrowed to the warehouses below. A user with no warehouse permission sees every enabled warehouse.')}
					</div>
					<div id="ip-enabled"></div></div>
				<div class="ip-save-bar"><button class="ip-btn ip-btn-primary" id="ip-save"><i class="fa fa-save"></i> Save Settings</button></div>`);
			this.enabled_ctrl = this._link_table('ip-enabled', s.enabled_warehouses, 'Warehouse', __('Select a warehouse'), { is_group: 0 });
			this.$content.find('.ip-switch input').on('change', (e) => {
				$(e.currentTarget).closest('.ip-switch').toggleClass('on', $(e.currentTarget).is(':checked'));
			});
			this.$content.find('#ip-save').on('click', () => this._save_settings());
		});
	}

	/** A row of on/off switches, each with the sentence that says what it does. */
	_switches(rows, s) {
		const esc = frappe.utils.escape_html;
		return `<div class="ip-switches">${rows.map(([key, label, note]) => `
			<label class="ip-switch${s[key] ? ' on' : ''}">
				<input type="checkbox" data-key="${key}" ${s[key] ? 'checked' : ''}>
				<span class="ip-switch-text">
					<span class="ip-switch-label">${esc(label)}</span>
					<span class="ip-switch-note">${esc(note)}</span>
				</span>
			</label>`).join('')}</div>`;
	}

	_link_table(mountId, values, doctype, placeholder, filters, addLabel) {
		const $mount = this.$content.find('#' + mountId);
		const $rows = $('<div class="ip-utable-rows"></div>').appendTo($mount);
		const rows = [];
		const addRow = (val) => {
			const $r = $(`<div class="ip-urow"><div class="c-user"></div>
				<button class="ip-row-del" title="${__('Remove')}"><i class="fa fa-times"></i></button></div>`).appendTo($rows);
			const ctrl = frappe.ui.form.make_control({
				parent: $r.find('.c-user')[0],
				df: { fieldtype: 'Link', fieldname: 'v', options: doctype, placeholder: placeholder,
					get_query: () => ({ filters: filters || {} }) },
				render_input: true,
			});
			if (val) ctrl.set_value(val);
			const rec = { $r, ctrl };
			rows.push(rec);
			$r.find('.ip-row-del').on('click', () => { rec.$r.remove(); const i = rows.indexOf(rec); if (i >= 0) rows.splice(i, 1); });
		};
		(values || []).forEach(addRow);
		$(`<button class="ip-btn ip-btn-light ip-uadd"><i class="fa fa-plus"></i> ${addLabel || __('Add')}</button>`)
			.appendTo($mount).on('click', () => addRow(''));
		return { get_values: () => [...new Set(rows.map((r) => r.ctrl.get_value()).filter(Boolean))] };
	}

	_save_settings() {
		const switches = {};
		this.$content.find('.ip-switch input').each(function () {
			switches[$(this).data('key')] = $(this).is(':checked') ? 1 : 0;
		});
		this.api('save_settings', {
			stock_validation: this.$content.find('#ip-validation').val(),
			default_warehouse: this.$content.find('#ip-warehouse').val(),
			enabled_warehouses: JSON.stringify(this.enabled_ctrl.get_values() || []),
			switches: JSON.stringify(switches),
		}).then(() => {
			// the form scripts cache the module's status per page load, so a switch that
			// has just changed would otherwise keep its old answer until a reload
			isoft_warehouse_location_management._status = null;
			frappe.show_alert({ message: __('Settings saved'), indicator: 'green' });
		});
	}

	// ------------------------------------------------------------------ util
	status_pill(status) {
		const map = { Requested: 'blue', 'In Progress': 'amber', Prepared: 'green', Cancelled: 'grey' };
		return `<span class="ip-pill ${map[status] || 'grey'}">${status}</span>`;
	}

};
