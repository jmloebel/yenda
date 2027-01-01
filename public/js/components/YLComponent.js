import YLComponentTaskbarItem from '../gui/YLComponentTaskbarItem.js';
import {t} from '../util/Localization.js';
import {fitEditWorkspaceFrameToBounds} from '../util/EditWorkspacePersistence.js';

export default class YLComponent {
	
	constructor(title, menuTitle, componentClass='component') {
		this._className = componentClass;
		this._views = [];
		this._taskbarTitle = menuTitle;
		this._title = title;
		this._footer = '';
		this._ui = {
			selected: false,
			metadataVisible: true,
			metadataExpandedColumns: null
		};
		this._helpTour = null;
		this.initFrame();
	}
	
	get views() {
		return this._views;
	}

	configureHelpTour(id, steps) {
		if ( typeof id !== 'string' || id.length === 0 || !Array.isArray(steps) ) return false;
		let normalizedSteps = steps.filter((step) => (
			step && typeof step.id === 'string' && step.id.length > 0
			&& (step.selector == null || typeof step.selector === 'string')
		)).map((step) => ({
			id: step.id,
			selector: step.selector || null,
			icon: step.icon || 'fas fa-info-circle',
			titleKey: step.titleKey || `onboarding.component.${id}.${step.id}.title`,
			descriptionKey: step.descriptionKey || `onboarding.component.${id}.${step.id}.desc`
		}));
		this._helpTour = normalizedSteps.length > 0 ? {id, steps: normalizedSteps} : null;
		this.updateHelpButtonVisibility();
		return this._helpTour !== null;
	}

	getHelpTour() {
		if ( !this._helpTour || !this._ui.element || !this._ui.element[0] ) return null;
		return {
			id: this._helpTour.id,
			root: this._ui.element[0],
			steps: this._helpTour.steps.map((step) => ({...step}))
		};
	}
	
	get ui() {
		return this._ui.element;
	}
	
	get taskbarItem() {
		return this._ui.taskbarItem;
	}

	get taskbarTitle() {
		return this._taskbarTitle;
	}
	set taskbarTitle(menuTitle) {
		this._taskbarTitle = menuTitle;
		if ( this._ui.taskbarItem ) this._ui.taskbarItem.updateUI();
	}	

	get title() {
		return this._title;
	}
	set title(title) {
		this._title = title;
		this.updateTitle();
		if ( this._ui.taskbarItem ) this._ui.taskbarItem.updateUI();
	}

	get footer() {
		return this._footer;
	}
	set footer(footer) {
		this._footer = footer;
		this.updateFooter();
	}
	
	setLocation(x, y) {
		if ( this._ui && this._ui.element ) {
			this._ui.element.css('left', x+'px');
			this._ui.element.css('top', y+'px');
			this.notifyWorkspaceStateChanged();
		}
	}
	
	getSize() {
		let size = {
			width: 125,
			height: 50,
		}
		if ( this._ui && this._ui.element ) {
			size.width = this._ui.element.width();
			size.height = this._ui.element.height();
		}
		return size;
	}
	setSize(width, height) {
		width = Math.max(125, width);
		height = Math.max(50, height);
		if ( this._ui && this._ui.element ) {
			this._ui.element.css('width', width+'px');
			this._ui.element.css('height', height+'px');
			this.notifyWorkspaceStateChanged();
		}
	}

	getWorkspaceType() {
		return null;
	}

	getWorkspaceState() {
		return {};
	}

	restoreWorkspaceState() {
		return Promise.resolve(true);
	}

	getWorkspaceDescriptor() {
		let type = this.getWorkspaceType();
		if ( !type ) return null;
		return {type, state: this.getWorkspaceState()};
	}

	_getInlinePixelStyle(property, fallback) {
		if ( !this._ui || !this._ui.element || !this._ui.element[0] ) return fallback;
		let numeric = Number.parseFloat(this._ui.element[0].style[property]);
		return Number.isFinite(numeric) ? numeric : fallback;
	}

	getWorkspaceFrameState() {
		let position = this._ui && this._ui.element ? this._ui.element.position() : {left: 0, top: 0};
		let size = this.getSize();
		return {
			x: this._getInlinePixelStyle('left', position && Number.isFinite(position.left) ? position.left : 0),
			y: this._getInlinePixelStyle('top', position && Number.isFinite(position.top) ? position.top : 0),
			width: this._getInlinePixelStyle('width', size.width),
			height: this._getInlinePixelStyle('height', size.height),
			minimized: !!(this._ui && this._ui.element && this._ui.element.hasClass('minimized')),
			maximized: !!(this._ui && this._ui.element && this._ui.element.hasClass('maximized')),
			metadataVisible: this.isMetadataVisible()
		};
	}

	applyWorkspaceFrameState(frame, bounds={}) {
		if ( !frame ) return false;
		let fitted = fitEditWorkspaceFrameToBounds(frame, bounds);
		this.setMinimized(false);
		this.setMaximized(false);
		this.setSize(fitted.width, fitted.height);
		this.setLocation(fitted.x, fitted.y);
		if ( this.hasMetadataView() ) this.setMetadataVisible(fitted.metadataVisible);
		this.setMaximized(fitted.maximized);
		this.setMinimized(fitted.minimized);
		return true;
	}

	fitWorkspaceFrameToBounds(bounds={}) {
		let frame = this.getWorkspaceFrameState();
		let fitted = fitEditWorkspaceFrameToBounds(frame, bounds);
		if ( frame.x === fitted.x && frame.y === fitted.y
			&& frame.width === fitted.width && frame.height === fitted.height ) return false;
		this.setSize(fitted.width, fitted.height);
		this.setLocation(fitted.x, fitted.y);
		return true;
	}

	notifyWorkspaceStateChanged() {
		if ( this._ui && this._ui.element ) this._ui.element.triggerHandler('ylworkspacechange');
	}
	
	/** returns the base element this component is editing, if applicable */
	get baseElement() {
		return null; // null if this component does not deal with HiBase elements
	}

	canSetProjectStartObject(silent=true) {
		return !!(typeof YLEditor !== 'undefined' && YLEditor.gui && typeof YLEditor.gui.checkAdminAbility === 'function' && YLEditor.gui.checkAdminAbility(silent));
	}

	setProjectStartObject(target) {
		if ( typeof YLEditor === 'undefined' || !YLEditor.gui || typeof YLEditor.gui.setProjectStartObject !== 'function' ) return Promise.resolve(false);
		return YLEditor.gui.setProjectStartObject(target, this);
	}
	
	updateTitle() {
		if ( this._ui.element ) this._ui.element.find('.frame-title').text(this._title);
	}

	updateFooter() {
		if ( this._ui.element ) this._ui.element.find('.frame-footer').html(this._footer);
	}
	
	updateLanguage() {
		for ( let view of this._views )
			view.updateLanguage();
		this._syncMetadataToggle();
		if ( this._ui.helpWidget ) this._ui.helpWidget.attr({title: t('onboarding.component.trigger'), 'aria-label': t('onboarding.component.trigger')});
	}

	refreshRuntimeState() {
		for ( let view of this._views ) {
			if ( view && typeof view.updateUI === 'function' ) view.updateUI();
		}
		this.updateHelpButtonVisibility();
	}

	receiveMessage(message, base ) {
		// do nothing
	}

	handleViewIntent(intent, payload, sourceView) {
		switch (intent) {
		case 'project-start:can-set':
			return this.canSetProjectStartObject(payload ? payload.silent !== false : true);
		case 'project-start:set':
			return this.setProjectStartObject(payload ? payload.target : null);
		default:
			return undefined;
		}
	}
	
	setSelected(selected) {
		if ( selected == this._ui.selected ) return;
		this._ui.selected = selected;
		if ( selected ) {
			this._ui.element.addClass('selected');
			this.setMinimized(false);
		} else this._ui.element.removeClass('selected');
		if ( this._ui.taskbarItem ) this._ui.taskbarItem.setSelected(selected);
	}
	
	setMinimized(minimized) {
		if ( minimized == this._ui.minimized ) return;
		this._ui.minimized = minimized;
		if ( minimized ) {
			this._ui.element.css('transformOrigin', (this._ui.taskbarItem.ui.position().left+30)+'px bottom');
			this._ui.element.addClass('minimized');
		} else {
			this._ui.element.removeClass('minimized');
			this._ui.element.css('transformOrigin', 'initial');
		}
		this.notifyWorkspaceStateChanged();
	}

	setMaximized(maximized) {
		maximized = !!maximized;
		if ( !this._ui || !this._ui.element || this._ui.element.hasClass('maximized') === maximized ) return;
		this._ui.element.toggleClass('maximized', maximized);
		this.notifyWorkspaceStateChanged();
	}

	countViews() {
		return this._views.length;
	}

	async requestClose() {
		return true;
	}

	/** Synchronous unload check. Navigation snapshots never contain these drafts. */
	hasUnsavedChanges() {
		return !!this._savePromise || (this._views || []).some(view => (
			view && typeof view.hasChanges === 'function' && view.hasChanges()
		));
	}

	toggleMetadataVisible() {
		if ( !this.hasMetadataView() ) return false;
		this.setMetadataVisible(!this.isMetadataVisible());
		return this.isMetadataVisible();
	}
	isHelpAvailable() {
		return !!(this._helpTour && this._helpTour.steps.length > 0);
	}

	updateHelpButtonVisibility() {
		if ( !this._ui.helpWidget ) return;
		this._ui.helpWidget.prop('hidden', !this.isHelpAvailable());
	}

	
	initFrame() {
		// setup frame
		this._ui.template = '<div class="ylcomponent-frame ylcomponent-'+this._className+'"><div class="frame-titlebar"><div class="frame-widgets"><div class="frame-widget frame-close"><i class="fas fa-circle"></i></div><div class="frame-widget frame-minimize"><i class="fas fa-circle"></i></div><div class="frame-widget frame-maximize"><i class="fas fa-circle"></i></div><div class="frame-widget frame-metadata"><i class="fas fa-columns"></i></div></div><span class="frame-title"></span><button type="button" class="frame-widget frame-help" hidden title="'+t('onboarding.component.trigger')+'" aria-label="'+t('onboarding.component.trigger')+'"><i class="far fa-question-circle" aria-hidden="true"></i></button></div><div class="frame-content"></div><div class="frame-footer"></div></div>';
		this._ui.element = $(this._ui.template);
		this._ui.content = this._ui.element.find('.frame-content');
		this._ui.metadataToggle = this._ui.element.find('.frame-metadata');
		this._ui.helpWidget = this._ui.element.find('.frame-help');
		this.updateHelpButtonVisibility();
		this.updateTitle();
		this.updateFooter();
		
		/* set frame event handlers */
		// close handler
		$(this._ui.element).find('.frame-close').click(this,function(ev) {
			ev.preventDefault();
			ev.stopPropagation();
			void YLEditor.gui.deregisterComponent(ev.data);
		});
		// minimize handler
		$(this._ui.element).find('.frame-minimize').click(this,function(ev) {
			ev.preventDefault();
			ev.stopPropagation();
			ev.data.setMinimized(true);
		});
		// maximize handler
		$(this._ui.element).find('.frame-maximize').click(this,function(ev) {
			ev.preventDefault();
			ev.stopPropagation();
			ev.data.setMaximized(!ev.data.ui.hasClass('maximized'));
		});
		// help handler
		$(this._ui.element).find('.frame-help').click(this,function(ev) {
			ev.preventDefault();
			ev.stopPropagation();
			void YLEditor.gui.showComponentHelp(ev.data);
		});
		// metadata handler
		$(this._ui.element).find('.frame-metadata').click(this,function(ev) {
			ev.preventDefault();
			ev.stopPropagation();
			ev.data.toggleMetadataVisible();
		});
	}
	
	initViews() {
		// setup taskbar item
		this._ui.taskbarItem = new YLComponentTaskbarItem(this);
		this._ui.metadataPanel = null;
		this._ui.metadataGutter = null;
		// close handler
		this._ui.taskbarItem.closeUI.click(this,function(ev) {
			ev.preventDefault();
			ev.stopPropagation();
			void YLEditor.gui.deregisterComponent(ev.data);
		});
		// set parent component for registered views
		for (let view of this._views) {
			if (Object.prototype.hasOwnProperty.call(view, '_component') || 'component' in view) view.component = this;
			else view._component = this;
		}
		
		// set view panel layout
		if ( this.countViews() == 1 ) {
			// single view in component
			this._ui.paneltemplate = '<div class="frame-panel frame-panel1"></div>';
			this._ui.content.append($(this._ui.paneltemplate));
			this._ui.content.find('.frame-panel1').append(this._views[0].ui);
			this._ui.content.css('grid-template-columns', '1fr');
		} else if ( this.countViews() == 2 ) {
			// 2 column layout
			this._ui.paneltemplate = '<div class="frame-panel frame-panel1"></div><div class="frame-gutter frame-gutter-panel1"><i class="frame-gutter-handle far fa-dot-circle"></i></div><div class="frame-panel frame-panel2"></div>';
			this._ui.content.append($(this._ui.paneltemplate));
			this._ui.content.find('.frame-panel1').append(this._views[0].ui);
			this._ui.content.find('.frame-panel2').append(this._views[1].ui);
			let dim1 = (this._views[0].preferredDimensions.gutter) ? this._views[0].preferredDimensions.gutter : '1fr';
			let dim2 = (this._views[1].preferredDimensions.gutter) ? this._views[1].preferredDimensions.gutter : '1fr';
			this._ui.content.css('grid-template-columns', dim1+' 8px '+dim2);
			if ( this.getMetadataViewIndex() === 1 ) {
				this._ui.metadataPanel = this._ui.content.find('.frame-panel2');
				this._ui.metadataGutter = this._ui.content.find('.frame-gutter-panel1');
			}
			this._ui.split = Split({ columnGutters: [{ track: 1, element: this._ui.content.find('.frame-gutter-panel1')[0], }], });
		} else if ( this.countViews() == 3 ) {
			// 3 column layout
			this._ui.paneltemplate = '<div class="frame-panel frame-panel1"></div><div class="frame-gutter frame-gutter-panel1"><i class="frame-gutter-handle far fa-dot-circle"></i></div><div class="frame-panel frame-panel2"></div><div class="frame-gutter frame-gutter-panel2"><i class="frame-gutter-handle far fa-dot-circle"></i></div><div class="frame-panel frame-panel3"></div>';
			this._ui.content.append($(this._ui.paneltemplate));
			this._ui.content.find('.frame-panel1').append(this._views[0].ui);
			let dim1 = (this._views[0].preferredDimensions.gutter) ? this._views[0].preferredDimensions.gutter : '2fr';
			this._ui.content.find('.frame-panel2').append(this._views[1].ui);
			let dim2 = (this._views[1].preferredDimensions.gutter) ? this._views[1].preferredDimensions.gutter : '6fr';
			this._ui.content.find('.frame-panel3').append(this._views[2].ui);
			let dim3 = (this._views[2].preferredDimensions.gutter) ? this._views[2].preferredDimensions.gutter : '3fr';
			this._ui.content.css('grid-template-columns', dim1+' 8px '+dim2+' 8px '+dim3);
			if ( this.getMetadataViewIndex() === 2 ) {
				this._ui.metadataPanel = this._ui.content.find('.frame-panel3');
				this._ui.metadataGutter = this._ui.content.find('.frame-gutter-panel2');
			}
			this._ui.split = Split({ // gutters specified in options
				columnMinSize:0, minSize:0,
			    columnGutters: [
				    { track: 1, element: this._ui.content.find('.frame-gutter-panel1')[0], },
				    { track: 3, element: this._ui.content.find('.frame-gutter-panel2')[0], }
			    ],
		    	});
		} else {
			console.log("GUI ERROR: Components with "+this.countViews()+" views are not supported!");
		}
		
		// set view properties

		// set frame properties
		let width = ( (this._views.length-1) * 8 ); // gutter size
		let height = 0;
		for ( let view of this._views ) width += view.preferredDimensions.width;
		for ( let view of this._views ) height = Math.max(height, view.preferredDimensions.height);
		this.ui.css('width', width+'px');
		this.ui.css('height', height+'px');
		if ( this.hasMetadataView() ) {
			this._ui.metadataExpandedColumns = this._ui.content.css('grid-template-columns');
			this._ui.metadataToggle.removeClass('metadata-unavailable');
			this.setMetadataVisible(true);
		} else {
			this._ui.metadataToggle.addClass('metadata-unavailable');
		}
	}

	setMetadataVisible(visible) {
		if ( !this.hasMetadataView() ) return;
		if ( visible === this._ui.metadataVisible && this._ui.metadataExpandedColumns != null ) {
			this._syncMetadataToggle();
			return;
		}

		if ( visible ) {
			if ( this._ui.metadataExpandedColumns ) this._ui.content.css('grid-template-columns', this._ui.metadataExpandedColumns);
			if ( this._ui.metadataGutter ) this._ui.metadataGutter.removeClass('metadata-collapsed');
			if ( this._ui.metadataPanel ) this._ui.metadataPanel.removeClass('metadata-collapsed');
		} else {
			this._ui.metadataExpandedColumns = this._ui.content.css('grid-template-columns');
			if ( this.countViews() === 2 && this.getMetadataViewIndex() === 1 ) this._ui.content.css('grid-template-columns', 'minmax(0, 1fr) 0px 0px');
			else {
				let panel1Width = Math.max(140, Math.round(this._ui.content.find('.frame-panel1').outerWidth() || 220));
				this._ui.content.css('grid-template-columns', panel1Width+'px 8px minmax(0, 1fr) 0px 0px');
			}
			if ( this._ui.metadataGutter ) this._ui.metadataGutter.addClass('metadata-collapsed');
			if ( this._ui.metadataPanel ) this._ui.metadataPanel.addClass('metadata-collapsed');
		}

		this._ui.metadataVisible = visible;
		this._syncMetadataToggle();
		this.notifyWorkspaceStateChanged();
	}
	
	isMetadataVisible() {
		return this.hasMetadataView() ? this._ui.metadataVisible !== false : false;
	}
	
	displayContentByID(contentID) {
		// implemented in subclass
		console.log('YLComponent::displayContentByID:not implemented for ID:', contentID);
	}
	
	hasMetadataView() {
		return this.getMetadataViewIndex() != null;
	}

	getMetadataViewIndex() {
		return this.countViews() === 3 ? 2 : null;
	}

	_syncMetadataToggle() {
		if ( !this._ui.metadataToggle ) return;
		this._ui.metadataToggle.toggleClass('metadata-active', this.isMetadataVisible());
		this._ui.metadataToggle.attr({
			title: this.isMetadataVisible() ? t('common.hideMetadata') : t('common.showMetadata'),
			'aria-label': this.isMetadataVisible() ? t('common.hideMetadata') : t('common.showMetadata')
		});
	}
	
}
