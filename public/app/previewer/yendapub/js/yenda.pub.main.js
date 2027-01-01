(function (global, factory) {
	typeof exports === 'object' && typeof module !== 'undefined' ? factory(exports, global.YendaPubSafety) :
	typeof define === 'function' && define.amd ? define(['exports', 'YendaPubSafety'], factory) :
	(factory((global.YendaPub = {}), global.YendaPubSafety));
}(this, (function (YendaPub, safety) { 'use strict';

	YendaPub.version = "v0.60";
	YendaPub.localization = typeof YendaPubLocalization !== 'undefined' ? YendaPubLocalization : null;
	YendaPub.t = function(key, parameters) {
		return YendaPub.localization ? YendaPub.localization.t(YendaPub.state.uilang, key, parameters) : key;
	};
	YendaPub.tp = function(key, count, parameters) {
		return YendaPub.localization ? YendaPub.localization.tp(YendaPub.state.uilang, key, count, parameters) : key;
	};
	
	YendaPub.defsettings = {
		debug: false,
		base: 'img/',
		datafile: '../../../projectdata.json',
		template: '<div style="position: relative; width: 100%; height: 100%"><div id="yendapub-listview"></div><div id="yendapub-viewer" style="background-color: grey; color: white; position: absolute; left:0px; right: 0px; top: 40px; bottom:0px;"></div><div id="YendaPub-mainmenu" style="border-bottom: 1px solid grey; background-color: white; position: absolute; left:0px;right:0px;top:0px;height: 40px; width: 100%;"><nav><a id="yendapub-homebutton" href="#"><img src="yendapub/img/home.png" style="border-right: 1px solid grey;" width="40" height="40" alt=""></a><span id="yendapub-titlebar" style="position: absolute;padding-left:0.5em" class="navbar-brand mb-0"> </span><div style="background-color: white; height: 39px" class="nav nav-pills float-end flex-column flex-sm-row" id="yendapub-paneltabs" role="tablist"><a class="nav-item nav-link active" data-id="metadata" id="yendapub-metadatatab" href="#" role="tab" aria-controls="yendapub-metadatapanel" aria-selected="true"></a><a class="nav-item nav-link" data-id="annotation" id="yendapub-annotationtab" href="#" role="tab" aria-controls="yendapub-annotationpanel" aria-selected="false"></a>&nbsp;<button type="button" id="yendapub-langswitcher" class="btn btn-sm btn-outline-secondary"><i class="fas fa-globe" aria-hidden="true"></i>&nbsp;<span></span></button></div></nav></div></div>',
		logo: 'yendapub/img/home.png',
		displaylayers: false,
		objectannotation: 'HIInternal.note'
	}
	
	YendaPub.controls = {};
	YendaPub.state = {
		filtersearch : false,
		uilang: 'de'
	};

	YendaPub.hideTooltips = function() {
		if ( YendaPub.controls.cancelLayerTooltip ) YendaPub.controls.cancelLayerTooltip();
		document.querySelectorAll('[data-yenda-tooltip]').forEach(function(element) {
			var tooltip = window.bootstrap.Tooltip.getInstance(element);
			if ( tooltip ) tooltip.hide();
		});
	}
	
	YendaPub.findItem = function(id) {
		// TODO tags
		var item = null;
		if ( (typeof id !== 'string' && typeof id !== 'number') || !id || !YendaPub.data || !YendaPub.data.items ) return null;
		if ( Object.prototype.hasOwnProperty.call(YendaPub.data.items, id) ) item = YendaPub.data.items[id];
		else Object.keys(YendaPub.data.items).forEach(function(key) {
			var base = YendaPub.data.items[key];
			if ( base.id == id ) { item = base; return; }
		});
		return item;
	}

	// -------------------------------------------------------
	
	YendaPub.getImageURL = function(img) {
		if ( !img ) return;		
		var imageURL = YendaPub.settings.token != null ? YendaPub.settings.base+img+"?token="+YendaPub.settings.token : YendaPub.settings.base+img;
		return imageURL;
	}

	// -------------------------------------------------------
	
	YendaPub.performSearch = function(search, field1 = '', search2 = '', field2 = '') {
		if ( !YendaPub.data.search ) return; // TODO
		
		if (YendaPub.settings.debug) console.log("Searching:: "+(YendaPub.state.filtersearch?'ADV':'BASIC')+': term1('+search+') - field1('+field1+') - term2('+search2+') - field2('+field2+')');
		var results = null;		
		
		if ( !YendaPub.state.filtersearch ) {
			// all field search
			if ( search.length > 2 ) results = YendaPub.data.search[YendaPub.state.lang].search(search,{});
		} else {
			// advanced filter search
			if ( search.length > 2 || search2.length > 2 ) {
				
				// search1
				var results1 = null;
				if ( search.length > 0 ) {
					var config = {bool: "OR"};
					if ( field1 != 'all' ) {
						config.fields = {};
						config.fields[field1] = {boost: 1};
					}
					results1 = YendaPub.data.search[YendaPub.state.lang].search(search,config);
				}
				// search2
				var results2 = null;
				if ( search2.length > 0 ) {
					var config = {bool: "OR"};
					if ( field2 != 'all' ) {
						config.fields = {};
						config.fields[field2] = {boost: 1};
					}
					results2 = YendaPub.data.search[YendaPub.state.lang].search(search2,config);
				}
				// combine results
				if ( results1 == null || results2 == null ) results = (results1 == null) ? results2 : results1;
				else {
					// AND
					results = [];
					results1.forEach(function(result) {
						var found = false;
						results2.forEach(function(result2) { if ( result.ref == result2.ref ) found = true; });
						if (found) results.push(result);
					});
				}
			}
		}
		
		
		if ( results != null ) {
			$('#yendapub-searchresults').show();
			$('#yendapub-searchresults ul').empty();
			if (YendaPub.settings.debug) console.log("-----");
			var resultinfo = results.length > 0 ? '<div class="alert alert-success border-success mt-1 yendapub-search-resultinfo">'+YendaPub.tp('search.results', results.length)+'</div>' : '<div class="alert alert-warning yendapub-search-resultinfo border-warning mt-3">'+YendaPub.t('search.noResults')+'</div>';
			$('#yendapub-searchresults ul').append('<li class="yendapub-sidebaritem">'+resultinfo+'</li>');
			results.forEach(function(result) {
				var item = YendaPub.findItem(result.ref);

				if ( item.metadata ) item.metadata.forEach(function(record) {
					var container = YendaPub._getSidebarItem(record, 'HIBase.comment', YendaPub.getItemIcon(item, true), null, YendaPub._getItemTitle(item, record));
					container.click(function() {
	//					YendaPub.controls.sidebar.close();
						YendaPub.displayItem(item);
					});
					$('#yendapub-searchresults ul').append(container);					
				});
			});
		} else $('#yendapub-searchresults').hide();
	}

	// -------------------------------------------------------

	YendaPub.setLoading = function(loading) {
		if ( loading ) $(YendaPub.controls.loading.getContainer()).show();
		else $(YendaPub.controls.loading.getContainer()).hide();
	}

	// -------------------------------------------------------
	
	YendaPub.setMetadata = function() {
		var object = null, view = YendaPub.state.curView, layer = null;
		if ( YendaPub.state.item.base == 'YLObject' || YendaPub.state.item.base == 'YLView' ||  YendaPub.state.item.base == 'YLLayer' ) {
			if ( YendaPub.state.item.base == 'YLObject' ) object = YendaPub.state.item;
			else if ( YendaPub.state.item.base == 'YLView' ) object = YendaPub.state.item.parent;
			else if ( YendaPub.state.item.base == 'YLLayer' ) {
				object = YendaPub.state.item.object;
				layer = YendaPub.state.item;
			}
		}
		
		// Metadata Panel
		var metadatapanel = $('#yendapub-metadatapanel');
		metadatapanel.empty();
		if ( YendaPub.state.item.base == 'YLLightTable' ) {
			YendaPub.state.item.metadata.forEach(function(mditem) {
				var active = (YendaPub.state.lang == mditem.language) ? 'yendapub-lang-active' : '';
				var title = YendaPub._getMDValue(mditem, 'HIBase.title');
				if ( title && title.length > 0 ) metadatapanel.append(
					'<div class="yendapub-mditem yendapub-lang yendapub-lang-'+YendaPub._escapeHTMLText(mditem.language)+' '+active+'">\
					<div class="yendapub-mdheader">'+YendaPub.t('metadata.lightTableTitle')+'</div>\
					<div class="yendapub-mdvalue">'+YendaPub._escapeHTMLText(title)+'</div>\
					</div>');
			});
		}
		
		if ( layer ) layer.metadata.forEach(function(mditem) {
			var active = (YendaPub.state.lang == mditem.language) ? 'yendapub-lang-active' : '';
			var title = YendaPub._getMDValue(mditem, 'HIBase.title');
			if ( title && title.length > 0 ) metadatapanel.append(
				'<div class="yendapub-mditem yendapub-lang yendapub-lang-'+YendaPub._escapeHTMLText(mditem.language)+' '+active+'">\
				<div class="yendapub-mdheader">'+YendaPub.t('metadata.layerTitle')+'</div>\
				<div class="yendapub-mdvalue">'+YendaPub._escapeHTMLText(title)+'</div>\
				</div>');
		});
		
		if ( object ) object.metadata.forEach(function(mditem) {
			var active = (YendaPub.state.lang == mditem.language) ? 'yendapub-lang-active' : '';
			Object.keys(YendaPub.data.templates).forEach(function(templatekey) {
				var template = YendaPub.data.templates[templatekey];
				if ( templatekey == 'HIBase' ) return;
				
				template.entries.forEach(function(entry) {
					if ( (templatekey+'.'+entry.tagname) == YendaPub.settings.objectannotation ) return;
					var value = YendaPub._getMDHTML(mditem, template.namespacePrefix+'.'+entry.tagname, entry.richText);
					if ( value && value.length > 0 ) {
						metadatapanel.append('<div class="yendapub-mditem yendapub-lang yendapub-lang-'+YendaPub._escapeHTMLText(mditem.language)+' '+active+'">\
						<div class="yendapub-mdheader">'+YendaPub._escapeHTMLText(YendaPub._getDisplayName(entry, YendaPub.state.uilang))+'</div>\
						<div class="yendapub-mdvalue">'+value+'</div>\
						</div>');
					}
				});
			});
		});
		
		if ( view ) view.metadata.forEach(function(mditem) {
			var active = (YendaPub.state.lang == mditem.language) ? 'yendapub-lang-active' : '';
			var title = YendaPub._getMDValue(mditem, 'HIBase.title');
			var source = YendaPub._getMDValue(mditem, 'HIBase.source');
			if ( title && title.length > 0 ) metadatapanel.append(
				'<div class="yendapub-mditem yendapub-lang yendapub-lang-'+YendaPub._escapeHTMLText(mditem.language)+' '+active+'">\
				<div class="yendapub-mdheader">'+YendaPub.t('metadata.viewTitle')+'</div>\
				<div class="yendapub-mdvalue">'+YendaPub._escapeHTMLText(title)+'</div>\
				</div>');
			if ( source && source.length > 0 ) metadatapanel.append(
				'<div class="yendapub-mditem yendapub-lang yendapub-lang-'+YendaPub._escapeHTMLText(mditem.language)+' '+active+'">\
				<div class="yendapub-mdheader">'+YendaPub.t('metadata.imageCredit')+'</div>\
				<div class="yendapub-mdvalue">'+YendaPub._escapeHTMLText(source)+'</div>\
				</div>');
		});
		

		// Annotation Panel
		var annotationpanel = $('#yendapub-annotationpanel');
		annotationpanel.empty();

		if ( view || YendaPub.state.item.base == 'YLLightTable' ) {
			var anno = ( YendaPub.state.item.base == 'YLLightTable' ) ? YendaPub.state.item : view;
			anno.metadata.forEach(function(mditem) {
				var active = (YendaPub.state.lang == mditem.language) ? 'yendapub-lang-active' : '';
				var annotation = YendaPub._getMDValue(mditem, 'HIBase.comment', true);
				if ( annotation && annotation.length > 0 ) annotationpanel.append('<div class="yendapub-mdvalue yendapub-lang '+active+' yendapub-lang-'+YendaPub._escapeHTMLText(mditem.language)+'">'+annotation+'</div>');
			});
		}
		
		if ( object ) object.metadata.forEach(function(mditem) {
			var active = (YendaPub.state.lang == mditem.language) ? 'yendapub-lang-active' : '';
			var value = YendaPub._getMDHTML(mditem, YendaPub.settings.objectannotation, YendaPub._isRichText(YendaPub.settings.objectannotation));
			if ( value && value.length > 0 ) {
				annotationpanel.append('<div class="yendapub-mditem yendapub-lang yendapub-lang-'+YendaPub._escapeHTMLText(mditem.language)+' '+active+'">\
				<div class="yendapub-mdheader">'+YendaPub.t('metadata.objectAnnotation')+'</div>\
				<div class="yendapub-mdvalue">'+value+'</div>\
				</div>');
			}
		});
		
		if ( layer ) layer.metadata.forEach(function(mditem) {
			var active = (YendaPub.state.lang == mditem.language) ? 'yendapub-lang-active' : '';
			var annotation = YendaPub._getMDValue(mditem, 'HIBase.comment', true);
			if ( annotation && annotation.length > 0 ) annotationpanel.append('<div class="yendapub-lang '+active+' yendapub-lang-'+YendaPub._escapeHTMLText(mditem.language)+'"><span class="yendapub-mdheader">'+YendaPub.t('metadata.layerAnnotation')+'</span><br><span class="yendapub-mdvalue">'+annotation+'</span></div>');
		});
		if ( YendaPub.state.item.base == 'YLLightTable' 
			&& YendaPub.state.item.annotation 
			&& YendaPub.state.item.annotation.visible ) YendaPub.setInfoPanel('annotation');
		
		// Inscription
/*		var inscriptionpanel = $('#yendapub-inscriptionpanel');
		inscriptionpanel.empty(); */
		if ( YendaPub.state.item && YendaPub.state.item.base == 'YLInscription' ) {
			YendaPub.state.item.metadata.forEach(function(mditem) {
				var active = (YendaPub.state.lang == mditem.language) ? 'yendapub-lang-active' : '';
				var content = YendaPub._getMDValue(mditem, 'HIBase.content', true);
				if ( content && content.length > 0 ) annotationpanel.prepend('<div class="yendapub-lang '+active+' yendapub-lang-'+YendaPub._escapeHTMLText(mditem.language)+'"><span class="yendapub-mdheader">Inschrift</span><br><span class="yendapub-mdvalue">'+content+'</span></div><hr />');
			});
			// show panel
			YendaPub.setInfoPanel('annotation');
		}
	
	};

	// -------------------------------------------------------
	
	YendaPub.getContentsListItem = function(content) {
		var listItem = '';
		var img = null;
		if ( !content ) return listItem;
		if ( !content.id ) content = YendaPub.findItem(content);
		if ( !content ) return listItem;
		var link = '#'+content.uuid;
//		if ( content.base == 'YLURL' ) link = content.url;
		if ( content.base == 'YLObject' ) {
			if ( content.views.length > 0 ) img = YendaPub.findItem(content.def).uuid+'_thumb.jpg';
		} else if ( content.base == 'YLView' ) img = content.uuid+'_thumb.jpg';
		else if ( content.base == 'YLLayer' ) img = content.uuid+'_thumb.jpg';
		
		if ( img ) {
			listItem = '<li><a href="'+YendaPub._escapeHTMLText(link)+'"><img src="'+YendaPub._escapeHTMLText(YendaPub.getImageURL(img))+'" alt="" /></a></li>';
			
		} else {
			listItem = '<a href="'+YendaPub._escapeHTMLText(link)+'"><li class="text">';
			listItem += YendaPub.getItemIcon(content);
			if ( content.base == 'YLGroup' ) listItem += ' <strong>'+YendaPub.t('content.group')+'</strong> ('+content.contents.length+')<br>';
			if ( content.base == 'YLText' ) listItem += ' <strong>'+YendaPub.t('content.text')+'</strong><br>';
			if ( content.base == 'YLURL' ) listItem += ' <strong>'+YendaPub.t('content.link')+'</strong><br>';
			if ( content.base == 'YLInscription' ) listItem += ' <strong>'+YendaPub.t('content.inscription')+'</strong><br>';
			// TODO Light tables
			
			content.metadata.forEach(function(mditem) {
				var active = (YendaPub.state.lang == mditem.language) ? 'yendapub-lang-active' : '';
				var title = content.base == 'YLInscription' ? YendaPub._getMDHTML(mditem, 'HIBase.content', true) : YendaPub._escapeHTMLText(YendaPub._getItemTitle(content, mditem));
				listItem += '<div class="yendapub-lang yendapub-lang-'+YendaPub._escapeHTMLText(mditem.language)+' '+active+'">'+title+'</div>';
			});
			if ( content.base == 'YLURL' ) {
				listItem += '<div class="yendapub-lang yendapub-lang-active">'+YendaPub._escapeHTMLText(content.title)+'</div>';
			}
			listItem += '</li></a>';
		}
		return listItem;
	}

	// -------------------------------------------------------
	
	YendaPub.setContentsList = function(contents) {
		if ( !contents ) return;
		
		$('#yendapub-listview').empty();
		var list = $('#yendapub-listview').append('<ul class="yendapub-contentslist"></ul>').find('.yendapub-contentslist');

		contents.forEach(function(content) {
			if ( !content.id ) content = YendaPub.findItem(content);
			list.append(YendaPub.getContentsListItem(content));
		});
	}
	
	// -------------------------------------------------------
	
	YendaPub.setTextContent = function() {
		if ( !YendaPub.state.item || YendaPub.state.item.base != 'YLText' ) return;

		$('#yendapub-listview').empty();
		var element = $('#yendapub-listview').append('<div class="yendapub-textcontent"></div>').find('.yendapub-textcontent');
		
		YendaPub.state.item.metadata.forEach(function(mditem) {
			var active = (YendaPub.state.lang == mditem.language) ? 'yendapub-lang-active' : '';
			var content = YendaPub._getMDValue(mditem, 'HIBase.content', true);
			element.append('<div class="yendapub-lang yendapub-lang-'+YendaPub._escapeHTMLText(mditem.language)+' '+active+'">'+content+'</div>');
		});
	}
	
	// -------------------------------------------------------
	
	YendaPub.setURLContent = function() {
		if ( !YendaPub.state.item || YendaPub.state.item.base != 'YLURL' ) return;

		$('#yendapub-listview').empty();
		var element = $('#yendapub-listview').append('<div class="yendapub-textcontent"></div>').find('.yendapub-textcontent');
		var title = YendaPub.state.item.title;
		if ( !title || title.length == 0 ) title = YendaPub.state.item.url;
		element.append('<h5>'+YendaPub.t('content.openExternal')+'</h5><br><p><a href="'+YendaPub._escapeHTMLText(YendaPub._safeURL(YendaPub.state.item.url))+'" target="_blank" rel="noopener noreferrer">'
		+YendaPub.getItemIcon(YendaPub.state.item)+' '+YendaPub._escapeHTMLText(title)+'</a></p><p>'+YendaPub._escapeHTMLText(YendaPub.state.item.lastAccess)+'</p>');
		element.append('<hr>').append($('<a href="#" class="text-dark"><i class="fas fa-long-arrow-alt-left" aria-hidden="true"></i></a>')
			.append(document.createTextNode(' ' + YendaPub.t('content.back')))
			.on('click', function(event) { event.preventDefault(); window.history.back(); }));
	}
	
	// -------------------------------------------------------
		
	YendaPub.loadHighRes = function() {
		YendaPub.setLoading(true);
		var img = $('<img />').appendTo(YendaPub.container).hide();
		img.data('view', YendaPub.state.curView );
		img.on('load', function(ev) {
			var view = $(ev.target).data('view');
			if ( !YendaPub.state.curView || !view || view.uuid != YendaPub.state.curView.uuid ) return;
			YendaPub.setLoading(false);
			YendaPub.image.setUrl( YendaPub.getImageURL(view.uuid+'.jpg') );			
			$(ev.target).remove();			
		});
		img.on('error', function(ev) {
			console.log("image high res loading failed: ", ev);
			YendaPub.setLoading(false);
			$(ev.target).remove();
		});
		img.attr('src', YendaPub.getImageURL(YendaPub.state.curView.uuid+'.jpg') );
	}
	
	// -------------------------------------------------------
	
	// A missing start is a navigation state, not a reason to modify project data.
	YendaPub._renderEmptyState = function(reason) {
		YendaPub.state.emptyReason = reason;
		var messages = {
			startUnavailable: [YendaPub.t('navigation.startUnavailableTitle'), YendaPub.t('navigation.startUnavailableBody')],
			emptyPublication: [YendaPub.t('navigation.emptyPublicationTitle'), YendaPub.t('navigation.emptyPublicationBody')],
			objectWithoutView: [YendaPub.t('navigation.objectWithoutViewTitle'), YendaPub.t('navigation.objectWithoutViewBody')]
		};
		var card = $('<section class="yendapub-empty-state" role="status" aria-live="polite"></section>');
		card.append($('<h2></h2>').text(messages[reason][0]));
		card.append($('<p></p>').text(messages[reason][1]));
		if ( reason === 'startUnavailable' ) {
			var actions = $('<div class="yendapub-empty-actions"></div>').appendTo(card);
			[['groups', 'panel.groups'], ['search', 'search.panel']].forEach(function(action) {
				$('<button type="button" class="btn btn-outline-primary"></button>').text(YendaPub.t(action[1]))
					.on('click', function() {
						YendaPub.controls.sidebar.open(action[0]);
						var target = action[0] === 'search' ? $('#yendapub-sidebar-searchfield') : $('#groups .leaflet-sidebar-close');
						target.trigger('focus');
					}).appendTo(actions);
			});
		}
		$('#yendapub-listview').empty().append(card).show();
		YendaPub._positionEmptyState();
	};
	YendaPub._positionEmptyState = function() {
		$('#yendapub-listview').toggleClass('yendapub-empty-with-info', !!(YendaPub.state.emptyReason && YendaPub.state.item && YendaPub.state.panel));
	};

	YendaPub._showUnavailableStart = function() {
		YendaPub._resetLayerHighlights();
		YendaPub.state.item = null;
		YendaPub.state.curView = null;
		YendaPub.state.curLayer = null;
		YendaPub.state.loaded = false;
		YendaPub.setLoading(false);
		YendaPub.hideTooltips();
		YendaPub.controls.tableGroup.clearLayers();
		YendaPub.controls.layerGroup.clearLayers();
		if ( YendaPub.image ) YendaPub.viewer.removeLayer(YendaPub.image);
		if ( YendaPub.controls.navigator && YendaPub.controls.navigator.container ) $(YendaPub.controls.navigator.container).hide();
		$('#yendapub-titlebar, #yendapub-metadatapanel, #yendapub-annotationpanel, #yendapub-linkslist, #yendapub-siteslist').empty();
		YendaPub.setAllViewsPanel();
		YendaPub.setInfoPanel(YendaPub.state.panel);
		var hasContent = Object.keys(YendaPub.data.items).some(function(key) {
			return YendaPub.data.items[key].base !== 'YLGroup';
		});
		YendaPub._renderEmptyState(hasContent ? 'startUnavailable' : 'emptyPublication');
	};

	YendaPub.displayItem = function(id) {
		var item = null;
		if ( id && typeof id === 'object' && id.id ) item = id; else item = YendaPub.findItem(id);
		if ( !item ) {
			if ( YendaPub.state.item ) {
				if ( YendaPub.state.item.uuid ) location.hash = YendaPub.state.item.uuid;
				else location.hash = YendaPub.state.item.id;
				return;
			}
			// Resolve at most one fallback. Never recursively retry the same absent
			// start (0, deleted ID, unknown UUID), or invent/persist a replacement.
			item = YendaPub.findItem(YendaPub.data.start);
			if ( !item ) { YendaPub._showUnavailableStart(); return; }
		}
		if ( YendaPub.state.item && item.id == YendaPub.state.item.id ) {
			if ( item.base === 'YLLayer' ) {
				YendaPub._resetLayerHighlights();
				YendaPub._focusLayer(false);
				YendaPub._highlightCurrentLayer();
			}
			return;
		}
		// A Layer link is a new navigation focus, not an additional selection.
		// Reused polygons must lose both their fill and pending flash animations.
		YendaPub._resetLayerHighlights();
		YendaPub.state.emptyReason = null;
		YendaPub._positionEmptyState();
		$('#yendapub-listview .yendapub-empty-state').remove();
		YendaPub.setLoading(true);
		
		YendaPub.state.item = item;
		if ( item.uuid ) location.hash = item.uuid; else location.hash = item.id;

		YendaPub.controls.tableGroup.clearLayers();
		YendaPub.hideTooltips();
		
		var view = null;
		var layer = (item.base == 'YLLayer') ? item : null;
		if ( item.base === 'YLObject' ) view = item.def ? YendaPub.findItem(item.def) : item.views[0];
		if ( item.base === 'YLView' ) view = item; 
		if ( item.base === 'YLLayer' ) view = item.parent;
		if ( item.base === 'YLInscription' ) {
			if ( YendaPub.state.curView && YendaPub.state.curView.parent.id == item.parent.id ) view = YendaPub.state.curView;
			else {
				var obj = item.parent;
				view = obj.def ? YendaPub.findItem(obj.def) : obj.views[0];
			}
		}
		
		// DISPLAY GROUP
		// -------------
		if ( item.base == 'YLGroup' ) {
			$('#yendapub-listview').show();
			YendaPub.setContentsList(item.contents);
			YendaPub.setInfoPanel(YendaPub.state.panel);				
		} else if ( item.base == 'YLText' ) {
			$('#yendapub-listview').show();
			YendaPub.setTextContent(item);
		} else if ( item.base == 'YLURL' ) {
			$('#yendapub-listview').show();
			YendaPub.setURLContent(item);
		} else $('#yendapub-listview').hide();
		

		// DISPLAY LIGHT TABLE
		// -------------------
		if ( item.base == 'YLLightTable' ) {
			view = null;
			if (!(typeof YendaPub.image === 'undefined')) YendaPub.viewer.removeLayer(YendaPub.image);
			YendaPub.controls.layerGroup.clearLayers();
			
			$(item.frames).each(function(index, frame) {
				var tooltip = '';
				var view = YendaPub.findItem(frame.content.ref);
				if ( view ) view.metadata.forEach(function(mditem) {
					var active = (YendaPub.state.lang == mditem.language) ? 'yendapub-lang-active' : '';
					var title = YendaPub._getMDValue(mditem, 'HIBase.title');
					if ( !title ) title = '';
					tooltip += '<div class="yendapub-lang yendapub-lang-'+YendaPub._escapeHTMLText(mditem.language)+' '+active+'">'+YendaPub._escapeHTMLText(title)+'</div>';
				});
				
				var marker = L.marker([-frame.y, frame.x], {
					icon: L.divIcon({
						html: '<div data-id="'+YendaPub._escapeHTMLText(frame.content.ref)+'" data-width="'+frame.width+'" data-height="'+frame.height+'" class="yendapub-frame" style="width: 100%; height:100%;">\
						<div class=""><img data-width="'+frame.content.width+'" data-height="'+frame.content.height+'" style="width:'+frame.content.width+'px; height:'+frame.content.height+'px" src="'+YendaPub._escapeHTMLText(YendaPub.getImageURL(frame.content.ref+'.jpg'))+'"></img>"\
						</div>',
						className: 'yendapub-framewrapper',
						iconSize: [frame.width, frame.height],
						iconAnchor: [0, 0]
					})
				}).on('dblclick', function() { YendaPub.displayItem(frame.content.ref) }).bindTooltip(tooltip,{
					direction: 'right',
					offset: [-6,-16]
				});
				marker.model = frame;
				marker.addTo(YendaPub.controls.tableGroup);

			});
			var viewerbounds = [[-(item.maxHeight),0], [0,item.maxWidth]];
			var bounds = [[-(item.maxHeight-item.minY),0], [0,item.maxWidth-item.minX]];
			YendaPub.viewer.setMinZoom( -100 );
			var minZoom = YendaPub.viewer.getBoundsZoom(viewerbounds);
			YendaPub.viewer.setMaxBounds(viewerbounds);
			YendaPub.viewer.setMinZoom( minZoom );
			YendaPub.viewer.panTo([0,0]);
			YendaPub.viewer.setZoom( minZoom );
			YendaPub._updateFrames();
			YendaPub.setLoading(false);
		}
		
		
		// DISPLAY OBJECT, VIEW, INSCRIPTION, LAYER
		// ----------------------------------------
		if ( view != null ) {
			var viewerbounds = [[view.height,0], [0,view.width]];
			var bounds = [[view.height,0], [0,view.width]];
			if ( !layer ) YendaPub.viewer.setMaxBounds(viewerbounds);
	
			var newView = true;
			if ( YendaPub.state.curView && YendaPub.state.curView == view ) {
				YendaPub.state.curLayer = layer;
				newView = false;
				YendaPub.setLoading(false);
			} else {
				// set up new view
				YendaPub.state.curView = view;
				YendaPub.state.curLayer = layer;
				YendaPub.controls.layerGroup.clearLayers();
				YendaPub.viewer.removeLayer(YendaPub.controls.layerGroup);
	//			YendaPub.curViewFileIndex = view.files.length-1;
				if ( YendaPub.controls.navigator && YendaPub.controls.navigator.container ) $(YendaPub.controls.navigator.container).hide();
			}
		
			if ( newView ) {
				if (!(typeof YendaPub.image === 'undefined')) YendaPub.viewer.removeLayer(YendaPub.image);
	//			YendaPub.image = L.imageOverlay(YendaPub.settings.base + HI.views[viewID].files[HI.curViewFileIndex].name, bounds);
				YendaPub.state.loaded = false;
				
				// preload image test
				var img = $('<img />').appendTo(YendaPub.container).hide();
				img.data('view', view );
				img.on('load', function(ev) {
					var view = $(ev.target).data('view');
					if ( !YendaPub.state.curView || !view || view.uuid != YendaPub.state.curView.uuid ) return;
					YendaPub.state.loaded = true;
					YendaPub.setLoading(false);
					YendaPub.image = L.imageOverlay(YendaPub.getImageURL(view.uuid+'_prev.jpg'), bounds);
					YendaPub.image.setBounds(bounds);
					YendaPub.viewer.addLayer(YendaPub.image);			
					
					if ( YendaPub.controls.navigator && YendaPub.controls.navigator.container ) $(YendaPub.controls.navigator.container).show();
					YendaPub._updateNavRect();
					$(ev.target).remove();
					
					YendaPub.loadHighRes();
					/*
					if ( HI.curViewFileIndex > 0 && HI.visible ) {
						HI.viewer.spin(true);
						HI.curViewFileIndex = HI.curViewFileIndex -1;
						HI.image.setUrl(HI.base + HI.curView.files[HI.curViewFileIndex].name);
						HI.image.setBounds([[HI.curView.files[HI.curViewFileIndex].height,0], [0,HI.curView.files[HI.curViewFileIndex].width]]);
						HI.viewer.setMaxBounds([[HI.curView.files[HI.curViewFileIndex].height,0], [0,HI.curView.files[HI.curViewFileIndex].width]]);
					}
					*/
					YendaPub.viewer.addLayer(YendaPub.controls.layerGroup);
					// The navigator is only visible after the image arrives; account
					// for that newly occupied space without zooming in again.
					YendaPub._focusLayer(false);
				});
				img.on('error', function(ev) {
					console.log("image loading failed: ", ev);
					// TODO display image loading error msg
					YendaPub.setLoading(false);
					$(ev.target).remove();
				});
				img.attr('src', YendaPub.getImageURL(view.uuid+'_prev.jpg') );
				/*
				YendaPub.image = L.imageOverlay( YendaPub.getImageURL(view.uuid+'.jpg'), bounds).on('load',function() {
					YendaPub.state.loaded = true;
					YendaPub.setLoading(false);
					YendaPub.viewer.addLayer(YendaPub.controls.layerGroup);
				}).on('error', function(ev) {
					console.log("image loading failed: ", ev);
					// TODO display image loading error msg
					YendaPub.setLoading(false);
				});
				*/
	//			$(YendaPub.controls.navimage).attr('src', YendaPub.settings.base + HI.views[viewID].files[HI.views[viewID].files.length-1].name);
				$(YendaPub.controls.navimage).attr('src', YendaPub.getImageURL(view.uuid+'_prev.jpg') );
			}
		
			if ( view.layers && Object.keys(view.layers).length > 0 ) {
				for (var i=0; i < Object.keys(view.layers).length; i++ ) {
					var layer = view.layers[Object.keys(view.layers)[i]];
					if ( !layer.polygon ) {
						layer.polygon = L.polygon(YendaPub._convertPoints(layer.polygons), {weight: 1,color: 'rgb('+layer.red+','+layer.green+','+layer.blue+')', opacity: 0, fillOpacity: 0});
						layer.polygon.model = layer;
						layer.polygon.on('mouseover', function () {
							if ( !this.model.link || this.model.link == 0 ) $(this.getElement()).css('cursor', 'grab');
							this.setStyle({'opacity': 1, 'fillOpacity': this.model.opacity });
						});
						layer.polygon.on('mouseout', function () {
							var opacity = YendaPub.state.allLayers ? 1 : 0;
							this.setStyle({'opacity': opacity, 'fillOpacity': 0 });
						});
						if ( layer.link != 0 ) {
							layer.polygon.on('click', function() {YendaPub.displayItem(this.model.link);})
						}
					}
					YendaPub.controls.layerGroup.addLayer(layer.polygon);
				}
			}
		
			$(YendaPub.container).fadeIn();
			if ( !YendaPub.state.curLayer || !Number.isFinite(YendaPub.viewer.getZoom()) ) {
				YendaPub.viewer.setMinZoom( -100 );
				var minZoom = YendaPub.viewer.getBoundsZoom(viewerbounds);
				YendaPub.viewer.setMinZoom( minZoom );
				YendaPub.viewer.setView(L.latLngBounds(viewerbounds).getCenter(), minZoom, {animate: false});
			}
		
			// calculate navigator image dimensions
			var cwidth = $(YendaPub.viewer.getContainer()).width() - 50, cheight = 100, padding = 2;
			var factor = Math.min ( cwidth / YendaPub.state.curView.width, cheight / YendaPub.state.curView.height );
			$(YendaPub.controls.navimage).css('height', YendaPub.state.curView.height * factor);
			$('.yendapub-navigator').css('height', Math.min ((YendaPub.state.curView.height * factor) + (padding * 2),104));
		
			YendaPub._highlightLayers();
			if ( YendaPub.state.curLayer ) {
				YendaPub._highlightCurrentLayer();
			} else YendaPub.viewer.fitBounds(bounds);
		} else {
			YendaPub.state.curView = null;
			YendaPub.state.curLayer = null;
			YendaPub.state.loaded = false;
			YendaPub.setLoading(false);
			if ( item.base !== 'YLLightTable' && YendaPub.image ) YendaPub.viewer.removeLayer(YendaPub.image);
			YendaPub.controls.layerGroup.clearLayers();
			YendaPub.viewer.removeLayer(YendaPub.controls.layerGroup);
			if ( YendaPub.controls.navigator && YendaPub.controls.navigator.container ) $(YendaPub.controls.navigator.container).hide();
		}
		
		YendaPub.setTitleBar();
		YendaPub.setMetadata(item);
		YendaPub.setAllViewsPanel();
		YendaPub.setRefsPanel();
		YendaPub.setInfoPanel(YendaPub.state.panel);
		// Measure panels after their contents/visibility have settled.
		if ( YendaPub.state.curLayer ) YendaPub._focusLayer(newView);
		if ( item.base === 'YLObject' && !view ) YendaPub._renderEmptyState('objectWithoutView');
		
		if (YendaPub.settings.debug) console.log("displaying "+item.base+" ", item);
	}
	
	// -------------------------------------------------------
	
	YendaPub.getItemIcon = function(item, classOnly = false) {
		var icon = '';
		if ( !item ) return icon;
		switch (item.base) {
			case 'YLObject': icon = 'fas fa-images'; break;
			case 'YLView': icon = 'fas fa-image'; break;
			case 'YLInscription': icon = 'fas fa-align-center'; break;
			case 'YLLayer': icon = 'fas fa-shapes'; break;
			case 'YLText': icon = 'fas fa-book'; break;
			case 'YLURL': icon = 'fas fa-share-square'; break;
			case 'YLLightTable': icon = 'fas fa-object-group'; break;
			case 'YLGroup': 
				icon = 'fas fa-folder-open';
				if ( item.type == 'tag' ) icon = 'fas fa-tag';
				break;
		}
		if ( !classOnly ) icon = '<i class="'+icon+'"></i>';
		
		return icon;
	}
	
	// -------------------------------------------------------
	
	YendaPub.setTitleBar = function() {		
		var item = YendaPub.state.item;
		var subinfo = '';
		$('#yendapub-titlebar').empty();
		if ( item.base == 'YLInscription' ) {
			subinfo = '&nbsp;('+YendaPub.getItemIcon(item)+')';
			item = YendaPub.state.curView;
		}
		item.metadata.forEach(function(mditem) {
			var active = (YendaPub.state.lang == mditem.language) ? 'yendapub-lang-active' : '';
			var title = YendaPub._getItemTitle(item, mditem) || YendaPub.t('content.unnamed');
			var titleElement = $('<span class="yendapub-lang yendapub-lang-'+YendaPub._escapeHTMLText(mditem.language)+' '+active+'">'+YendaPub.getItemIcon(item)+subinfo+'&nbsp;&nbsp;<span></span></span>');
			titleElement.find('span').text(title);
			$('#yendapub-titlebar').append(titleElement);
		});		
		if ( item.base == "YLURL" ) {
			var title = item.title;
			if ( !title || title.length == 0 ) title = YendaPub.t('content.externalLink');
			var titleElement = $('<span class="yendapub-lang yendapub-lang-active">'+YendaPub.getItemIcon(item)+'&nbsp;&nbsp;<span></span></span>');
			titleElement.find('span').text(title);
			$('#yendapub-titlebar').append(titleElement);
		}
	}
	
	// -------------------------------------------------------
	
	YendaPub.setLanguage = function(lang) {
		$('.yendapub-lang-active').removeClass('yendapub-lang-active');
		$('.yendapub-lang-'+lang).addClass('yendapub-lang-active');
		YendaPub.state.lang = lang;
		YendaPub._updateLanguageControl();
		if ( YendaPub.controls.layerGroup && YendaPub.state.loaded ) {
			YendaPub.viewer.removeLayer(YendaPub.controls.layerGroup);
			YendaPub.viewer.addLayer(YendaPub.controls.layerGroup);
		}
	}
	
	// -------------------------------------------------------
	
	YendaPub.switchLanguage = function() {
		var index = YendaPub.data.languages.indexOf(YendaPub.state.lang);
		index++;
		if ( index >= YendaPub.data.languages.length ) index = 0;
		YendaPub.setLanguage(YendaPub.data.languages[index]);
	}
	
	// -------------------------------------------------------
	
	YendaPub.setUILanguage = function(uilang) {
		YendaPub.state.uilang = YendaPub.localization ? YendaPub.localization.normalizeLocale(uilang) : (uilang === 'en' ? 'en' : 'de');
		document.documentElement.lang = YendaPub.state.uilang;
		document.title = YendaPub.t('document.title');
		$('.yendapub-uilang-active').removeClass('yendapub-uilang-active');
		$('.yendapub-uilang-'+YendaPub.state.uilang).addClass('yendapub-uilang-active');
		$('#yendapub-homebutton').attr({'title': YendaPub.t('chrome.home'), 'aria-label': YendaPub.t('chrome.home')});
		$('#yendapub-metadatatab').text(YendaPub.t('chrome.metadata'));
		$('#yendapub-annotationtab').text(YendaPub.t('chrome.annotation'));
		YendaPub._updateLanguageControl();
		if ( YendaPub.state.emptyReason ) YendaPub._renderEmptyState(YendaPub.state.emptyReason);
	}

	YendaPub._updateLanguageControl = function() {
		if ( !YendaPub.controls.langswitcher || !YendaPub.data || !YendaPub.data.languages || YendaPub.data.languages.length < 2 ) return;
		var currentIndex = YendaPub.data.languages.indexOf(YendaPub.state.lang);
		if ( currentIndex < 0 ) currentIndex = 0;
		var nextLanguage = YendaPub.data.languages[(currentIndex + 1) % YendaPub.data.languages.length];
		var label = YendaPub.t('chrome.contentLanguage', {
			current: String(YendaPub.state.lang || YendaPub.data.languages[currentIndex]).toUpperCase(),
			next: String(nextLanguage).toUpperCase()
		});
		YendaPub.controls.langswitcher.attr({'title': label, 'aria-label': label});
	}
	// -------------------------------------------------------
	
	YendaPub.setInfoPanel = function(panelname) {
		YendaPub.state.panel = panelname;
		$('.yendapub-infopanel').hide();
		$('.yendapub-infopanelwrapper').hide();
		$('#yendapub-listview .yendapub-contentslist').css('margin-right','0px');
		$('#yendapub-paneltabs a').removeClass('active');
		$('#yendapub-paneltabs a').attr('aria-selected', 'false');
		if ( YendaPub.state.panel && YendaPub.state.item ) {
			$('#yendapub-listview .yendapub-contentslist').css('margin-right','300px');
			$('.yendapub-infopanelwrapper').show();
			$('#yendapub-'+YendaPub.state.panel+'panel').show();
			$('#yendapub-'+YendaPub.state.panel+'tab').addClass('active');
			$('#yendapub-'+YendaPub.state.panel+'tab').attr('aria-selected', 'true');
		}
		YendaPub._updateNavRect();
		YendaPub._positionEmptyState();
	}
	
	// -------------------------------------------------------
	
	YendaPub.setAllViewsPanel = function() {
		var allviewslist = $('#yendapub-allviewslist');
		allviewslist.empty();
		if ( !YendaPub.state.curView ) {
			YendaPub.controls.sidebar.disablePanel('allviews');
			return;
		}
		YendaPub.controls.sidebar.enablePanel('allviews');
		YendaPub.state.curView.parent.views.forEach(function(view) {
			if ( view.base != 'YLView' && view.base != 'YLInscription' ) return;
			var active = '';
			if ( view.id == YendaPub.state.curView.id ) active = 'active';
			if ( view.base == 'YLView' ) 
				allviewslist.append(
				'<li class="yendapub-listitem"><a href="#'+YendaPub._escapeHTMLText(view.uuid)+'"><img class="'+active+'" src="'+YendaPub._escapeHTMLText(YendaPub.getImageURL(view.uuid+'_thumb.jpg'))+'"></a></li>');
			else {
				allviewslist.append(YendaPub.getContentsListItem(view));
			}
		});
	}

	// -------------------------------------------------------
	
	YendaPub.setRefsPanel = function() {
		var linksList = $('#yendapub-linkslist');
		var sitesList = $('#yendapub-siteslist');
		linksList.empty();
		sitesList.empty();
		if ( YendaPub.state.item.refs.length > 0 ) 
			YendaPub.state.item.refs.forEach(function(ref) { linksList.append(YendaPub.getContentsListItem(ref)); });
		else linksList.append($('<p></p>').text(YendaPub.t('common.none')));
		var sites = YendaPub._findItemSites(YendaPub.state.item);
		if ( sites.length > 0 )
			sites.forEach(function(site) { sitesList.append(YendaPub.getContentsListItem(site)); });
		else sitesList.append($('<p></p>').text(YendaPub.t('common.none')));
	}
	
	// -------------------------------------------------------
	// private functions
	// -------------------------------------------------------

	YendaPub._convertPoints = function(pointstring) {
		var converted = [];
		var polchunks = pointstring.split('|');
		polchunks.forEach(function(polchunk){
			var chunks = polchunk.split(';');
			var type = chunks.shift();
			var item = [];
			chunks.forEach(function(chunk) {
				var points = chunk.split('#');
				item.push([
					YendaPub.state.curView.height-(points[1]*YendaPub.state.curView.height), 
					points[0]*YendaPub.state.curView.width
				]);
			});
			converted.push(item);
		});
		return converted;
	}
	
	YendaPub._updateFrames = function (viewerzoom) {
		if ( !viewerzoom ) viewerzoom = YendaPub.viewer.getZoom();
		$('.yendapub-frame').each(function(index, frame) {
			var item = YendaPub.findItem($(frame).data('id'));
			var width = $(frame).data('width');
			var height = $(frame).data('height');
			
			var iwidth = $(frame).find('img').data('width');
			var iheight = $(frame).find('img').data('height');
			
			var zoom;
			if ( viewerzoom == 0 ) zoom = 1;
			else if ( viewerzoom < 0 ) zoom = 1.0 / Math.abs(viewerzoom-1);
			else zoom = 1.0 * (viewerzoom+1);

			$(frame).parent().css('width',(width*zoom)+'px');
			$(frame).parent().css('height',(height*zoom)+'px');
			
			$(frame).find('img').css('width',(iwidth*zoom)+'px');
			$(frame).find('img').css('height',(iheight*zoom)+'px');
		});
	}

	YendaPub._updateNavRect = function() {
		if ( YendaPub.state.curView ) {
			var cwidth = $(YendaPub.viewer.getContainer()).width();
			var cheight = 100;
			var factor = Math.min ( cwidth / YendaPub.state.curView.width, cheight / YendaPub.state.curView.height );
			var padding = 0;
			var navrect = $('.yendapub-navrect');
		    	var top = Math.max(0, ((YendaPub.state.curView.height-YendaPub.viewer.getBounds().getNorth())*factor)+padding);
		    	var left = Math.max(0,(YendaPub.viewer.getBounds().getWest()*factor)+padding);
		    	var bottom = Math.max(0, (YendaPub.state.curView.height*factor)-((YendaPub.state.curView.height-YendaPub.viewer.getBounds().getSouth())*factor)-padding);
		    	var right = Math.max(0, (YendaPub.state.curView.width*factor)-(YendaPub.viewer.getBounds().getEast()*factor)-padding);
		    	navrect.css('top',top+'px');
		    	navrect.css('left',left+'px');
		    	navrect.css('bottom',bottom+'px');
		    	navrect.css('right',right+'px');
		
			// dynamically show and hide navigator control if necessary
			if ( top == 0 && bottom == 0 && left == 0 && right == 0 ) {
				if ( $(YendaPub.controls.navigator.container).is(":visible") ) $(YendaPub.controls.navigator.container).hide();
			} else {
				if ( ! $(YendaPub.controls.navigator.container).is(":visible") ) $(YendaPub.controls.navigator.container).fadeIn();
			}
			// adjust for info panels
			if ( YendaPub.state.panel && ($(YendaPub.viewer.getContainer()).height() - $('#yendapub-'+YendaPub.state.panel+'panel').height() - 130) < 0 ) {
				$('.yendapub-navigator').css('right', $('.yendapub-infopanelwrapper').width()+'px');
			} else $('.yendapub-navigator').css('right', '0px');
		} else {
			$(YendaPub.controls.navigator.container).hide();
		}

		$('.yendapub-infopanelwrapper').css('height', $(YendaPub.viewer.getContainer()).height()+'px');
	},

	YendaPub._getDisplayName = function(entry, uilang) {
		if ( !entry ) return null;
		var name = entry.tagname;
		if ( entry.displayNames ) entry.displayNames.forEach(function(dispname) {
			if ( dispname.language == uilang && dispname.displayName && dispname.displayName.length > 0 ) name = dispname.displayName ;
		});
		return name;
	}
	
	YendaPub._convertLineXML = function(xml) {
		var value = ''
		if ( !xml ) return value;
		$(xml).find('line').each(function(index, line) {
			$(line).contents().each(function(index,content) {
				if (content.nodeType == 3) {
					value += '{#}regular{#}'+content.nodeValue;
				} else {
					switch (content.nodeName) {
					case 'b':
						value += '{#}bold{#}';
						break;
					case 'i':
						value += '{#}italic{#}';
						break;
					case 'u':
						value += '{#}underline{#}';
						break;
					case 'link':
						// TODO check if this need a local # in front
						value += '{#}link:'+convertLink($(content).attr('ref'))+'{#}';
						break;
					default:
						if (YendaPub.settings.debug) console.log("UNKNOWN MULT LINE CONTENT: "+content.nodeName, element);
						break;
					}
					if ( $(content).text().length > 0 ) value += $(content).text();
				}
			});
			value += "\n";
		});
		return value;
	}
	
	YendaPub._decodeRichtext = function(value, astext) {
		var chunks = String(value == null ? '' : value).split('{#}');
		var parsed = '';
		var tags = {bold: 'b', italic: 'i', underline: 'u', subscript: 'sub', superscript: 'sup'};
		var text = function(content) {
			var escaped = YendaPub._escapeHTMLText(String(content || '').replace(/\{\\#\}/g, '{#}'));
			return astext ? escaped : escaped.replace(/\r\n|\r|\n/g, '<br>');
		};
		for (var index = 0; index < chunks.length; index++) {
			var mode = chunks[index];
			if (!mode) continue;
			if (mode === 'literal') parsed += chunks[++index] || '';
			else if (mode === 'regular') parsed += text(chunks[++index]);
			else if (Object.prototype.hasOwnProperty.call(tags, mode)) {
				parsed += '<' + tags[mode] + '>' + text(chunks[++index]) + '</' + tags[mode] + '>';
			} else if (mode.startsWith('link:')) {
				var link = mode.substring(5);
				if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(link)) link = '#' + link;
				var label = text(chunks[++index]);
				var href = YendaPub._safeURL(link);
				parsed += href ? '<a href="' + YendaPub._escapeHTMLText(href) + '">' + label + '</a>' : label;
			} else parsed += text(mode);
		}
		// Literal HTML may span chunks. Sanitize once, after assembling the display value.
		return YendaPub._sanitizeHTML(parsed.replace(/(?:<br>)+$/, ''));
	}

	YendaPub._isRichText = function(key) {
		var richtext  = false;
		if ( !key || key.split('.').length != 2 ) return richtext;
		var nsprefix = key.split('.')[0];
		var tagname = key.split('.')[1];
		if ( YendaPub.data.templates[nsprefix] ) YendaPub.data.templates[nsprefix].entries.forEach(function(entry) {
			if ( entry.tagname == tagname ) richtext = entry.richText;
		});
		return richtext;
	}
	
	YendaPub._getMDValue = function(record, key, richtext = false, astext = false) {
		var value = null;
		if ( record.contents ) record.contents.forEach(function(md) { if ( md.key && md.key == key ) value = md.value; });
		if ( value && richtext ) value = YendaPub._decodeRichtext(value, astext);
		if ( value != null ) value = value.trim();
		return value;
	}

	// Objects prefer the project's title field, then the same fallbacks as IIIF and the search index.
	YendaPub._getItemTitle = function(item, record) {
		var keys = item.base == 'YLObject' ? [YendaPub.data.objectTitleKey, 'dc.title', 'HIBase.title'] : ['HIBase.title'];
		for ( var i = 0; i < keys.length; i++ ) {
			var title = keys[i] ? YendaPub._getMDValue(record, keys[i]) : null;
			if ( title ) return title;
		}
		return '';
	}

	YendaPub._escapeHTMLText = function(value) {
		return String(value == null ? '' : value)
			.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
	}

	YendaPub._sanitizeHTML = function(value) {
		return safety ? safety.html(value) : YendaPub._escapeHTMLText(value);
	}

	YendaPub._safeURL = function(value) {
		return safety ? safety.safeURL(value) : '';
	}

	YendaPub._getMDHTML = function(record, key, richtext = false, astext = false) {
		var value = YendaPub._getMDValue(record, key, richtext, astext);
		return richtext ? value : YendaPub._escapeHTMLText(value);
	}

	YendaPub._normalizeLayerTooltipRichText = function(value) {
		return YendaPub._sanitizeHTML(value);
	}

	/**
	 * Build the visible Layer annotation from the current publication language.
	 * The title is plain legacy metadata while the annotation is the decoded,
	 * Bootstrap-sanitized legacy rich-text representation.
	 */
	YendaPub._getLayerTooltipContent = function(layer, language) {
		if ( !layer || !Array.isArray(layer.metadata) ) return '';
		var title = '';
		var annotation = '';
		layer.metadata.forEach(function(mditem) {
			if ( mditem && mditem.language == language ) {
				title = YendaPub._getMDValue(mditem, 'HIBase.title') || '';
				annotation = YendaPub._getMDValue(mditem, 'HIBase.comment', true) || '';
			}
		});
		var parts = [];
		title = title.trim();
		annotation = annotation.trim();
		if ( title.length > 0 ) parts.push(YendaPub._escapeHTMLText(title));
		if ( annotation.length > 0 ) parts.push(YendaPub._normalizeLayerTooltipRichText(annotation));
		return parts.join('<br>');
	}
	
	YendaPub._getSidebarItem = function(mditem, mdcontent, classname, size, title) {
		var langclass = 'yendapub-lang yendapub-lang-'+mditem.language;
		if ( mditem.language == YendaPub.state.lang ) langclass += ' yendapub-lang-active'
		var header = title || YendaPub._getMDValue(mditem, 'HIBase.title') || YendaPub.t('content.unnamed');
		var details = YendaPub._getMDValue(mditem, mdcontent, true, true);
		if ( !details || details.length == 0 ) details = "&nbsp;";
		var sizeinfo = '';
		if ( size ) sizeinfo = '<div class="text-end">'+YendaPub._escapeHTMLText(size)+'</div>';
		
		var item = $('<li class="yendapub-sidebaritem '+YendaPub._escapeHTMLText(langclass)+'">\
			<div class="yendapub-sidebaritem-type"><i class="'+YendaPub._escapeHTMLText(classname)+'">'+sizeinfo+'</i></div>\
			<div class="yendapub-sidebaritem-header">'+YendaPub._escapeHTMLText(header)+'</div>\
			<div class="yendapub-sidebaritem-details">'+details+'</div>\
		</li>');
		
		return item;
	}

	YendaPub._findItemSites = function(item) {
		var sites = [];
		if ( !item ) return sites;
		
		Object.keys(YendaPub.data.items).forEach(function(searchitemkey) {
			var searchitem = YendaPub.data.items[searchitemkey];
			if ( searchitem.refs.includes(item.id) && !sites.includes(searchitem.id) ) sites.push(searchitem.id);
		});
		
		return sites;
	}
		
	YendaPub._getItemLinks = function(item) {
		var links = [];
		if ( !item ) return links;
				
		if ( item.base == 'YLLayer' && item.link && item.link > 0 ) links.push(item.link);
		
		item.metadata.forEach(function(mditem) {
			mditem.contents.forEach(function(content) {
				var matchallsupport = true;
				var valLinks;
				try {
					valLinks = Array.from(content.value.toString().matchAll(/{#}link:([#%\-a-z0-9A-Z_\.~:\/]+){#}/g), m => `${m[1]}`);
					
				} catch (err) {
					matchallsupport = false;
					valLinks = content.value.toString().match(/{#}link:([#%\-a-z0-9A-Z_\.~:\/]+){#}/g);
					if ( !valLinks ) valLinks = [];
				}
				valLinks.forEach(function(value) {
					if ( !matchallsupport ) {
						value = value.replace(/{#}link:/g,'');
						value = value.replace(/{#}/g,'');
					}
					if ( value.startsWith('#') ) value = value.substring(1);
					if ( value.startsWith('O') || value.startsWith('V') || value.startsWith('I') || value.startsWith('L')
					     || value.startsWith('T') || value.startsWith('G') || value.startsWith('U') || value.startsWith('X') )
						value = value.substring(1);
					var linkitem = YendaPub.findItem(value);
					if ( linkitem && !links.includes(linkitem.id) ) links.push(linkitem.id);
				});
			});
		});
		return links;
	}

	YendaPub._startSearchWorker = function() {
		var worker, blobURL, data = YendaPub.data;
		function cleanup() {
			if (worker) worker.terminate();
			if (blobURL) { URL.revokeObjectURL(blobURL); blobURL = null; }
		}
		function failed() {
			cleanup();
			// Keep navigation usable even if a browser policy blocks workers.
			setTimeout(function() {
				if (YendaPub.data !== data) return;
				$('#yendapub-sidebar-searchfield,#yendapub-sidebar-searchfield2')
					.prop('disabled', true).attr('placeholder', YendaPub.t('search.unavailable'));
				$('#yendapub-searchresults').show().find('ul').empty()
					.append($('<li class="yendapub-sidebaritem" role="status">').text(YendaPub.t('search.unavailable')));
			}, 0);
		}
		try {
			var workerURL = 'yendapub/js/yenda.pub.search.js';
			if (window.location.protocol === 'file:') {
				var embedded = document.getElementById('yendapub-embedded-search-worker');
				var source = embedded && JSON.parse(embedded.textContent);
				if (typeof source !== 'string' || !source) throw new Error('Missing offline search worker');
				blobURL = URL.createObjectURL(new Blob([source], {type: 'text/javascript'}));
				workerURL = blobURL;
				embedded.remove();
			}
			worker = new Worker(workerURL);
			worker.onerror = failed;
			worker.onmessageerror = failed;
			worker.onmessage = function(ev) {
				try {
					if (YendaPub.data !== data) return;
					var search = {};
					data.languages.forEach(function(lang) {
						search[lang] = elasticlunr.Index.load(ev.data.store[lang]);
					});
					data.search = search;
					$('#yendapub-sidebar-searchfield').trigger('change');
				} catch (error) { failed(); }
				finally { cleanup(); }
			};
			worker.postMessage({items:data.items, groups:data.groups, templates:data.templates, languages:data.languages, objectTitleKey:data.objectTitleKey});
		} catch (error) { failed(); }
	};

	YendaPub._setupProjectData = function() {
		YendaPub.data.texts = [];
		YendaPub.data.tables = [];
		
		YendaPub._startSearchWorker();
		
		// sort template keys and add to search index
		Object.keys(YendaPub.data.templates).forEach(function(templatekey) {
			var template = YendaPub.data.templates[templatekey];
			template.sortOrder = template.sortOrder.split(',').map(Number);
			if ( template.sortOrder.length == 1 && template.sortOrder[0] === 0 ) template.sortOrder = [];
			template.entries.sort(function ( a, b ) {
				if ( template.sortOrder.indexOf(a.id) < template.sortOrder.indexOf(b.id) ) return -1;
				if ( template.sortOrder.indexOf(a.id) > template.sortOrder.indexOf(b.id) ) return 1;
				return 0;
			});
		});
						
		$(Object.keys(YendaPub.data.items)).each(function(index, key) {
			var item = YendaPub.data.items[key];
			item.refs = YendaPub._getItemLinks(item);
			if ( item.base ) {
				switch ( item.base ) {
				case 'YLObject':
					// sort views
					item.sortOrder = item.sortOrder.split(',').map(Number);
					if ( item.sortOrder.length == 1 && item.sortOrder[0] === 0 ) item.sortOrder = [];
					item.views.sort(function ( a, b ) {
						if ( item.sortOrder.indexOf(a.id) < item.sortOrder.indexOf(b.id) ) return -1;
						if ( item.sortOrder.indexOf(a.id) > item.sortOrder.indexOf(b.id) ) return 1;
						return 0;
					});
					item.views.forEach(function (view) {
						view.refs = YendaPub._getItemLinks(view);
						view.parent = item;
						YendaPub.data.items[view.uuid] = view;
						if ( view.base && view.base == "YLView" ) {
							if ( !item.def || item.def == 0 ) item.def = view.id;
							// sort layers
							view.sortOrder = view.sortOrder.split(',').map(Number);
							if ( view.sortOrder.length == 1 && view.sortOrder[0] === 0 ) view.sortOrder = [];
							view.layers.sort(function ( a, b ) {
								if ( view.sortOrder.indexOf(a.id) < view.sortOrder.indexOf(b.id) ) return 1;
								if ( view.sortOrder.indexOf(a.id) > view.sortOrder.indexOf(b.id) ) return -1;
								return 0;
							});
							view.layers.forEach(function (layer) {
								layer.refs = YendaPub._getItemLinks(layer);
								layer.parent = view; layer.object = item;
								YendaPub.data.items[layer.uuid] = layer;
							});
						}
					});
					break;
				case 'YLText':
					YendaPub.data.texts.push(item);
					break;	
				case 'YLLightTable':
					// parse light table xml
					item.metadata = [];
					item.frames = [];
					try {
						var xml = $.parseXML(item.xml);
						$(xml).find('title').each(function(index, title) {
							var titletext = $(title).text().trim();
							var anno = '';
							if ( $(xml).find('annotation').length > 0 ) anno = YendaPub._convertLineXML($(xml).find('annotation')[0]);
							item.metadata.push({
								language:$(title).attr('xml:lang'),
								contents: [
									{ key: 'HIBase.title', value: titletext},
									{ key: 'HIBase.comment', value: anno}
								]
							});
						});
						$(xml).find('frame').each(function(index, frame) {
							item.frames.push({
								base: 'YLFrame',
								x: parseInt($(frame).attr('x')),
								y: parseInt($(frame).attr('y')) - 48,
								width: parseInt($(frame).attr('width')),
								height: parseInt($(frame).attr('height')),
								content: {
									x: parseInt($(frame).find('> frameContent').attr('x')),
									y: parseInt($(frame).find('> frameContent').attr('y')),
									width: parseInt($(frame).find('> frameContent').attr('width')),
									height: parseInt($(frame).find('> frameContent').attr('height')),
									ref: $(frame).find('> frameContent').attr('ref'),
								}
							});
						});
						if ( $(xml).find('frameAnn').length > 0 ) {
							var ann = $($(xml).find('frameAnn')[0]);
							item.annotation = {
								x: parseInt(ann.attr('x')),
								y: parseInt(ann.attr('y')) - 48,
								width: parseInt(ann.attr('width')),
								height: parseInt(ann.attr('height')),
								visible: ( ann.attr('visible') && ann.attr('visible') == 'true' ) ? true: false,
							};
						}
					} catch (e) { console.log('YendaPub::Failed parsing light table XML', item, e); }
					var maxWidth = 0, maxHeight = 0;
					var minX = 10000, minY = 10000;
					item.frames.forEach(function(frame) {
						if ( (frame.x+frame.width) > maxWidth ) maxWidth = frame.width+frame.x;
						if ( (frame.y+frame.height) > maxHeight ) maxHeight = frame.height+frame.y;
						if ( frame.x < minX ) minX = frame.x;
						if ( frame.y < minY ) minY = frame.y;
					});
					item.minX = minX; item.minY = minY;
					item.maxWidth = maxWidth; item.maxHeight = maxHeight;
					YendaPub.data.tables.push(item);
					break;	
				}
			}
		})
		// add groups and tags
		YendaPub.data.groups.forEach(function(group) {
			group.refs = YendaPub._getItemLinks(group);
			YendaPub.data.items[group.uuid] = group;
		});
		Object.keys(YendaPub.data.tags).forEach(function(tagkey) {
			YendaPub.data.tags[tagkey].refs = [];
//			YendaPub.data.items[YendaPub.data.tags[tagkey].uuid] = YendaPub.data.tags[tagkey];
		});
	}
	
	// Pixel space available for a linked Layer, excluding the overlaid panels.
	YendaPub._layerFocusArea = function() {
		var map = YendaPub.viewer, size = map.getSize(), rect = map.getContainer().getBoundingClientRect();
		var left = 12, right = size.x - 12, top = 12, bottom = size.y - 12;
		var sidebar = map.getContainer().querySelector('.leaflet-sidebar');
		var zoomControls = map.getContainer().querySelector('.leaflet-top.leaflet-left');
		var info = map.getContainer().querySelector('.yendapub-infopanelwrapper');
		var navigator = map.getContainer().querySelector('.yendapub-navigator');
		if ( sidebar && sidebar.getBoundingClientRect().width > 0 ) left = Math.max(left, sidebar.getBoundingClientRect().right - rect.left + 12);
		if ( zoomControls && zoomControls.getBoundingClientRect().width > 0 ) left = Math.max(left, zoomControls.getBoundingClientRect().right - rect.left + 12);
		if ( info && info.style.display !== 'none' && info.getBoundingClientRect().width > 0 ) right = Math.min(right, info.getBoundingClientRect().left - rect.left - 12);
		if ( navigator && navigator.style.display !== 'none' && navigator.getBoundingClientRect().height > 0 ) bottom = Math.min(bottom, navigator.getBoundingClientRect().top - rect.top - 12);
		// On very small screens the panels can cover the entire image. Close the
		// optional panels for navigation instead of fitting into an empty space.
		if ( right - left < 80 || bottom - top < 80 ) {
			if ( YendaPub.controls.sidebar ) YendaPub.controls.sidebar.close();
			YendaPub.setInfoPanel(null);
			left = Math.min(120, size.x / 3); right = size.x - 12;
			if ( bottom - top < 80 ) { if ( navigator ) $(navigator).hide(); bottom = size.y - 12; }
		}
		return {left: left, top: top, right: Math.max(left + 1, right), bottom: Math.max(top + 1, bottom)};
	};

	YendaPub._focusLayer = function(newView) {
		var layer = YendaPub.state.curLayer, map = YendaPub.viewer, view = YendaPub.state.curView;
		if ( !layer || !layer.polygon || !view ) return;
		var bounds = layer.polygon.getBounds(); // Union of every polygon, never just the first ring.
		if ( !bounds.isValid() ) return;
		map.stop();
		var area = YendaPub._layerFocusArea(), size = map.getSize();
		var nw = map.latLngToContainerPoint(bounds.getNorthWest()), se = map.latLngToContainerPoint(bounds.getSouthEast());
		if ( !newView && nw.x >= area.left && nw.y >= area.top && se.x <= area.right && se.y <= area.bottom ) return;
		var paddingTL = L.point(area.left, area.top), paddingBR = L.point(size.x - area.right, size.y - area.bottom);
		var maxZoom = newView ? map.getMaxZoom() : map.getZoom();
		// Allow a wider fit than the old full-map minimum when panels obscure it.
		map.setMinZoom(-100);
		var imageBounds = L.latLngBounds([[0, 0], [view.height, view.width]]);
		var minimum = map.getBoundsZoom(imageBounds, false, paddingTL.add(paddingBR));
		var zoom = Math.min(maxZoom, map.getBoundsZoom(bounds, false, paddingTL.add(paddingBR)));
		map.setMinZoom(Math.min(minimum, zoom));
		// Extra margin permits asymmetric panel-aware centering at image edges.
		var scale = map.options.crs.scale(zoom);
		map.setMaxBounds([[-size.y / scale, -size.x / scale], [view.height + size.y / scale, view.width + size.x / scale]]);
		map.fitBounds(bounds, {paddingTopLeft: paddingTL, paddingBottomRight: paddingBR, maxZoom: maxZoom, animate: false});
	};

	YendaPub._highlightCurrentLayer = function() {
		var layer = YendaPub.state.curLayer;
		if ( !layer || !layer.polygon ) return;
		layer.polygon.setStyle({opacity: 1, fillOpacity: layer.opacity});
		$(layer.polygon.getElement()).stop(true, true).fadeIn(500).fadeOut(500).fadeIn(500);
	};

	YendaPub._sizeLayerTooltip = function(element) {
		var rect = YendaPub.viewer.getContainer().getBoundingClientRect();
		element.style.setProperty('--yenda-tooltip-width', Math.max(1, rect.width - 24) + 'px');
		element.style.setProperty('--yenda-tooltip-height', Math.max(1, rect.height - 40) + 'px');
	};

	YendaPub._layerTooltipPopperConfig = function(config, drag) {
		var boundary = YendaPub.viewer.getContainer();
		return Object.assign({}, config, {strategy: 'fixed', modifiers: config.modifiers.concat([
			{name: 'flip', options: {boundary: boundary, padding: 12}},
			{name: 'preventOverflow', options: {boundary: boundary, padding: 12, altAxis: true, tether: false}},
			{name: 'computeStyles', options: {adaptive: false, gpuAcceleration: false}},
			{name: 'yendaDraggedAnnotation', enabled: true, phase: 'beforeWrite', requires: ['computeStyles'], fn: function(data) {
				if ( !drag.position ) return;
				var rect = boundary.getBoundingClientRect(), size = data.state.rects.popper;
				var x = Math.max(rect.left + 12, Math.min(drag.position.x, rect.right - size.width - 12));
				var y = Math.max(rect.top + 12, Math.min(drag.position.y, rect.bottom - size.height - 12));
				drag.position = {x: x, y: y};
				Object.assign(data.state.styles.popper, {left: x + 'px', top: y + 'px', transform: 'none'});
			}}
		])});
	};

	YendaPub._bindLayerTooltipDrag = function(element, instance, drag) {
		var content = element.querySelector('.tooltip-inner');
		var pointer = null, previous = null;
		function move(dx, dy) {
			var rect = element.getBoundingClientRect(), position = drag.position || {x: rect.left, y: rect.top};
			drag.position = {x: position.x + dx, y: position.y + dy};
			element.classList.add('yendapub-tooltip-moved');
			instance.update();
		}
		element.addEventListener('pointerdown', function(event) {
			// Preserve direct mouse dragging, but leave links and scrollbars usable.
			// Touch readers can scroll long annotations normally without drag capture.
			if ( event.button !== 0 || event.pointerType === 'touch' || event.target.closest('a, button, input, select, textarea') ) return;
			var rect = content.getBoundingClientRect();
			if ( event.target === content && (event.clientX < rect.left + content.clientLeft || event.clientX >= rect.left + content.clientLeft + content.clientWidth) ) return;
			event.preventDefault(); event.stopPropagation();
			pointer = event.pointerId; previous = {x: event.clientX, y: event.clientY};
			drag.active = true;
			element.classList.add('yendapub-tooltip-dragging');
			element.setPointerCapture(pointer);
		});
		element.addEventListener('pointermove', function(event) {
			if ( event.pointerId !== pointer ) return;
			event.preventDefault(); event.stopPropagation();
			move(event.clientX - previous.x, event.clientY - previous.y);
			previous = {x: event.clientX, y: event.clientY};
		});
		function release() { pointer = null; previous = null; drag.active = false; element.classList.remove('yendapub-tooltip-dragging'); }
		element.addEventListener('pointerup', release);
		element.addEventListener('pointercancel', release);
		element.addEventListener('lostpointercapture', release);
		element.addEventListener('keydown', function(event) {
			if ( event.key === 'Escape' ) { event.preventDefault(); instance.hide(); }
		});
	};

	YendaPub._resetLayerHighlights = function() {
		YendaPub.controls.layerGroup.eachLayer(function(polygon) {
			if ( polygon.model.base === 'YLFrame' ) return;
			// Finish/cancel jQuery's queue before setting Leaflet's authoritative
			// SVG styles, otherwise an old fade can reappear after a rapid click.
			$(polygon.getElement()).stop(true, true).css('opacity', '').show();
			polygon.setStyle({opacity: YendaPub.state.allLayers ? 1 : 0, fillOpacity: 0});
		});
	};

	YendaPub._highlightLayers = function() {
		if ( YendaPub.state.allLayers ) YendaPub.controls.layerGroup.eachLayer(function (polygon) {
			if ( polygon.model.base == 'YLFrame' ) return; 
			polygon.setStyle({'opacity': 1});
		});
		else YendaPub.controls.layerGroup.eachLayer(function (polygon) {
			if ( polygon.model.base == 'YLFrame' ) return; 
			polygon.setStyle({'opacity': 0});
		});
	}
	
	YendaPub._setupUI = function() {
		// -----------
		// Init Viewer
		// -----------
		YendaPub.viewer = L.map('yendapub-viewer', {
			minZoom: 1.0, maxZoom: 1.0, zoomSnap: 0.000001, zoomControl: false, attributionControl: false, crs: L.CRS.Simple, center: [0.0, 0.0]
		}).on('resize', function(ev) {
			if (YendaPub.state.curView != null) {
				var bounds = [[YendaPub.state.curView.height,0], [0,YendaPub.state.curView.width]];		
				if ( YendaPub.state.curLayer ) YendaPub._focusLayer(false);
				else {
					YendaPub.viewer.setMinZoom( -100 );
					var minZoom = YendaPub.viewer.getBoundsZoom(bounds);
					YendaPub.viewer.setMinZoom( minZoom );
				}
				var cwidth = $(YendaPub.viewer.getContainer()).width() - 50;
				var cheight = 100;
				var padding = 2;
				var factor = Math.min ( cwidth / YendaPub.state.curView.width, cheight / YendaPub.state.curView.height );
				$(YendaPub.state.navimage).css('height', YendaPub.state.curView.height * factor);
				$('.yendapub-navigator').css('height', Math.min ((YendaPub.state.curView.height * factor) + (padding * 2),104));
				YendaPub._updateNavRect();
			}
			document.querySelectorAll('.yendapub-layer-tooltip').forEach(YendaPub._sizeLayerTooltip);
			document.querySelectorAll('[data-yenda-tooltip]').forEach(function(element) {
				var tooltip = window.bootstrap.Tooltip.getInstance(element);
				if ( tooltip ) tooltip.update();
			});
		}).on('movestart', YendaPub.hideTooltips)
		.on('move', function (ev){ YendaPub._updateNavRect(); } )
		.on('zoomend', function (ev) { YendaPub._updateNavRect(); YendaPub._updateFrames() })
		.on('zoomanim', function (ev) { 
			var targetzoom = ev.target._animateToZoom;
			if ( targetzoom ) YendaPub._updateFrames(targetzoom);
		 });
		// Light Table Control
		YendaPub.controls.tableGroup = L.featureGroup();
		YendaPub.viewer.addLayer(YendaPub.controls.tableGroup);
		
		// Layer Control
		YendaPub.controls.layerGroup = L.layerGroup();
		YendaPub.controls.layerGroup.on('add', function (group) {
			YendaPub._highlightLayers();
			YendaPub._highlightCurrentLayer();

			var timeout = null, ttelement = null, visible = false;
			var cancel = function() { if ( timeout ) window.clearTimeout(timeout); timeout = null; };
			YendaPub.controls.cancelLayerTooltip = cancel;
			YendaPub.controls.layerTooltipElements = [];
			$(YendaPub.controls.layerGroup.getLayers()).each(function(index, item) {
				if ( this.model.base == 'YLFrame' ) return;
				var template = '<div class="tooltip" role="tooltip"><div class="tooltip-arrow"></div><div class="tooltip-inner yendapub-tooltip-inner" tabindex="0"></div></div>';
				var content = YendaPub._getLayerTooltipContent(this.model, YendaPub.state.lang);
				var active = content.length > 0;
				var element = item.getElement();
				if ( !element ) return;
				var existingTooltip = window.bootstrap.Tooltip.getInstance(element);
				if ( existingTooltip ) existingTooltip.dispose();
				$(element).off('.yendaLayerTooltip');
				element.removeAttribute('data-yenda-tooltip');
				var drag = {position: null, active: false};
				if ( active ) {
					new window.bootstrap.Tooltip(element, {
						placement: 'auto',
						title: content,
						trigger: 'manual',
						template: template,
						customClass: 'yendapub-layer-tooltip yendapub-tooltip-'+this.model.id,
						html: true,
						allowList: Object.assign({}, window.bootstrap.Tooltip.Default.allowList, {div: ['tabindex']}),
						animation: false,
						delay: { "show": 0, "hide": 0 },
						container: document.body,
						popperConfig: function(config) { return YendaPub._layerTooltipPopperConfig(config, drag); }
					});
					YendaPub.controls.layerTooltipElements.push(element);
					element.setAttribute('data-yenda-tooltip', 'true');
					$(element)
					.on('mouseenter.yendaLayerTooltip focusin.yendaLayerTooltip', function(ev) {
						var next = window.bootstrap.Tooltip.getInstance(this);
						cancel();
						timeout = window.setTimeout(function(){
							if ( ttelement ) ttelement.hide();
							ttelement = next;
							if ( ttelement ) ttelement.show();
						}, 500);
					})
					.on('mouseleave.yendaLayerTooltip focusout.yendaLayerTooltip', function(ev) {
						cancel();
						timeout = window.setTimeout(function(){if (visible && ttelement) ttelement.hide();visible=false;ttelement=null;}, 500);
					})
					.on('shown.bs.tooltip.yendaLayerTooltip', function() { visible = true; })
					.on('inserted.bs.tooltip.yendaLayerTooltip', function() {
						var tooltip = $('.yendapub-tooltip-'+item.model.id);
						drag.position = null; drag.active = false;
						YendaPub._sizeLayerTooltip(tooltip[0]);
						YendaPub._bindLayerTooltipDrag(tooltip[0], window.bootstrap.Tooltip.getInstance(element), drag);
						tooltip.off('.yendaLayerTooltip').on('mouseenter.yendaLayerTooltip focusin.yendaLayerTooltip pointerdown.yendaLayerTooltip', cancel);
						tooltip.on('mouseleave.yendaLayerTooltip focusout.yendaLayerTooltip', function(ev) {
							cancel();
							if ( drag.active || this.contains(ev.relatedTarget) || this.contains(document.activeElement) ) return;
							timeout = window.setTimeout(function(){if (visible && ttelement) ttelement.hide();visible=false;ttelement=null;}, 500);
						});
					});	
				}
			});
		});
		YendaPub.controls.layerGroup.on('remove', function() {
			YendaPub.hideTooltips();
			(YendaPub.controls.layerTooltipElements || []).forEach(function(element) {
				var tooltip = window.bootstrap.Tooltip.getInstance(element);
				if ( tooltip ) tooltip.dispose();
				$(element).off('.yendaLayerTooltip');
			});
			YendaPub.controls.layerTooltipElements = [];
		});
		
		// loading control
		YendaPub.controls.loading = L.control.custom({
			position: 'topleft',
			content : '<a title="'+YendaPub.t('chrome.loading')+'" aria-label="'+YendaPub.t('chrome.loading')+'" class="text-primary">\
			<i class="fas fa-spin fa-spinner"></i>\
			</a>',
			classes : 'leaflet-bar leaflet-control',
			style   : { margin: '10px', padding: '0px 0 0 0', cursor: 'pointer' },
		}).addTo(YendaPub.viewer);
					
	
		// Zoom Control
		L.Control.zoomHome = L.Control.extend({ options: {
			position: 'topleft',
		        zoomInText: '+',
		        zoomInTitle: YendaPub.t('chrome.zoomIn'),
		        zoomOutText: '-',
		        zoomOutTitle: YendaPub.t('chrome.zoomOut'),
		        zoomHomeText: '<i class="fas fa-image" style="line-height:1.65;"></i>',
		        zoomHomeTitle: YendaPub.t('chrome.zoomHome')
		}, onAdd: function (map) {
		        var controlName = 'leaflet-control-zoom', container = L.DomUtil.create('div', controlName + ' leaflet-bar'), options = this.options;
		        this._zoomInButton = this._createButton(options.zoomInText, options.zoomInTitle, controlName + '-in', container, this._zoomIn);
		        this._zoomHomeButton = this._createButton(options.zoomHomeText, options.zoomHomeTitle, controlName + '-home', container, this._zoomHome);
		        this._zoomOutButton = this._createButton(options.zoomOutText, options.zoomOutTitle, controlName + '-out', container, this._zoomOut);
		        this._updateDisabled();
		        map.on('zoomend zoomlevelschange', this._updateDisabled, this);
		        return container;
		}, onRemove: function (map) { map.off('zoomend zoomlevelschange', this._updateDisabled, this); },
		_zoomIn: function (e) { this._map.zoomIn(e.shiftKey ? 1.5 : 0.5); },
		_zoomOut: function (e) { this._map.zoomOut(e.shiftKey ? 1.5 : 0.5); },
		_zoomHome: function (e) { 
			var bounds;
			if ( YendaPub.state.curView ) bounds = [[YendaPub.state.curView.height,0], [0,YendaPub.state.curView.width]];
			else if ( YendaPub.state.item && YendaPub.state.item.base === 'YLLightTable' && YendaPub.state.item.frames.length > 0 ) bounds = [[-(YendaPub.state.item.maxHeight),0], [0,YendaPub.state.item.maxWidth]];
			else return;

			YendaPub.viewer.fitBounds(bounds);
		},
		_createButton: function (html, title, className, container, fn) {
		        var link = L.DomUtil.create('a', className, container);
		        link.innerHTML = html;
			link.href = "#";
		        link.title = title;
		        link.setAttribute('aria-label', title);
		        L.DomEvent.on(link, 'mousedown dblclick', L.DomEvent.stopPropagation)
			.on(link, 'click', L.DomEvent.stop).on(link, 'click', fn, this).on(link, 'click', this._refocusOnMap, this);
		        return link;
		}, _updateDisabled: function () {
			var map = this._map, className = 'leaflet-disabled';
			L.DomUtil.removeClass(this._zoomInButton, className);
			L.DomUtil.removeClass(this._zoomOutButton, className);
			if (map._zoom === map.getMinZoom()) L.DomUtil.addClass(this._zoomOutButton, className);
			if (map._zoom === map.getMaxZoom()) L.DomUtil.addClass(this._zoomInButton, className);
		}});
		YendaPub.controls.zoom = new L.Control.zoomHome();
		YendaPub.controls.zoom.addTo(YendaPub.viewer);
		
		// All Layers Control
		YendaPub.state.allLayers = YendaPub.settings.displaylayers;
		var state = YendaPub.state.allLayers ? 'bg-primary text-white' : '';
		var layerControlLabel = YendaPub.t(YendaPub.state.allLayers ? 'chrome.hideAllLayers' : 'chrome.showAllLayers');
		YendaPub.controls.layers = L.control.custom({
			position: 'topleft',
			content : '<a class="'+state+'" href="#" role="button" aria-pressed="'+YendaPub.state.allLayers+'" title="'+layerControlLabel+'" aria-label="'+layerControlLabel+'"><i class="fas fa-shapes" aria-hidden="true"></i></a>',
			classes : 'leaflet-bar leaflet-control',
			style   : { margin: '10px', padding: '0px 0 0 0', cursor: 'pointer' },
			events: {
				click: function(data) {
					data.preventDefault();
					YendaPub.state.allLayers = !YendaPub.state.allLayers;
					YendaPub._highlightLayers();
					var link = $(this).find('a');
					if ( YendaPub.state.allLayers ) link.addClass('bg-primary text-white');
					else link.removeClass('bg-primary text-white');
					var label = YendaPub.t(YendaPub.state.allLayers ? 'chrome.hideAllLayers' : 'chrome.showAllLayers');
					link.attr({'aria-pressed': String(YendaPub.state.allLayers), 'title': label, 'aria-label': label});
				}
			}
		}).addTo(YendaPub.viewer);
		
		// Navigator Control
                YendaPub.controls.navigator = L.control.custom({
			position: 'bottomright',
			content : '<img id="yendapub-navimage" src="#" alt="'+YendaPub.t('chrome.navigatorImage')+'" style="height:100px"/><div class="yendapub-navrect"></div><div class="yendapub-navarea" draggable="true"></div>',
			classes : 'yendapub-navigator',
			style   : { boxShadow: '0 1px 5px rgba(0, 0, 0, 0.65)', borderRadius: '4px' },
			events  : {
			    click: function(data) {
				    var cwidth = $(YendaPub.viewer.getContainer()).width() - 50, cheight = 100, padding = 2;
				    var factor = Math.min ( cwidth / YendaPub.state.curView.width, cheight / YendaPub.state.curView.height );
				    var x = (data.offsetX - padding), y = (data.offsetY - padding);
				    YendaPub.viewer.panTo([YendaPub.state.curView.height - (y/factor),x/factor]);
				    YendaPub._updateNavRect();
				    $('.yendapub-navigator').is(":visible");
			    },
			    drag: function(data) {
				    var cwidth = $(YendaPub.viewer.getContainer()).width() - 50, cheight = 100, padding = 2;
				    var factor = Math.min ( cwidth / YendaPub.state.curView.width, cheight / YendaPub.state.curView.height );
				    var x = (data.offsetX - padding), y = (data.offsetY - padding);
				    YendaPub.viewer.panTo([YendaPub.state.curView.height - (y/factor),x/factor]);
				    YendaPub._updateNavRect();
			    }
                    }
                });
		YendaPub.controls.navigator.addTo(YendaPub.viewer);
		YendaPub.controls.navimage = $('#yendapub-navimage');
		
		// Metadata Control 
		YendaPub.controls.infopanel = L.control.custom({
			position: 'topright',
			content : '<div id="yendapub-metadatapanel" class="yendapub-infopanel"></div><div id="yendapub-annotationpanel" class="yendapub-infopanel"></div>',// <div id="yendapub-inscriptionpanel" class="yendapub-infopanel"></div>',
			classes : 'leaflet-control yendapub-infopanelwrapper',
		}).addTo(YendaPub.viewer);
		// events
		$('#yendapub-paneltabs a').click(function(event) {
			event.preventDefault();
			var panel = $(this).data('id');
			if ( panel == YendaPub.state.panel ) panel = null;
			YendaPub.setInfoPanel(panel);
		});
		YendaPub.setInfoPanel(YendaPub.settings.infopanel ? YendaPub.settings.infopanel : null);
		
		// Home Control
		$('#yendapub-homebutton').click(function(event) {event.preventDefault();YendaPub.displayItem(YendaPub.data.start)});
		$('#yendapub-homebutton img')
		.on('mouseenter', function() {$(this).attr('src','yendapub/img/home.png')})
		.on('mouseleave', function() {$(this).attr('src',YendaPub.settings.logo)});
		$('#yendapub-homebutton img').attr('src',YendaPub.settings.logo);

		// search control
		var searchpanel = { id: 'search', tab: '<i class="fa fa-search" aria-hidden="true"></i>',
			pane: '<div id="yendapub-searchoptions"><div class="input-group input-group-sm mb-3"><label class="input-group-text" for="yendapub-search-fieldfilter1">'+YendaPub.t('search.in')+'</label><select class="form-select" id="yendapub-search-fieldfilter1"><option selected value="all">'+YendaPub.t('search.allFields')+'</option></select></div><div class="input-group input-group-sm mb-0"><label class="input-group-text" for="yendapub-sidebar-searchfield2">'+YendaPub.t('search.and')+'</label><input id="yendapub-sidebar-searchfield2" type="text" class="form-control" aria-label="'+YendaPub.t('search.placeholder')+'" placeholder="'+YendaPub.t('search.placeholder')+'" style="background-color: white;"><button type="button" id="yendapub-search-clear2" class="fas fa-times-circle" title="'+YendaPub.t('search.clear')+'" aria-label="'+YendaPub.t('search.clear')+'"></button></div><div class="input-group input-group-sm mb-2"><label class="input-group-text" for="yendapub-search-fieldfilter2">'+YendaPub.t('search.in')+'</label><select class="form-select" id="yendapub-search-fieldfilter2"><option selected value="all">'+YendaPub.t('search.allFields')+'</option></select></div></div><div id="yendapub-searchresults" aria-live="polite"><ul class="yendapub-sidebarlist"></ul></div>',
			title: '<div id="yendapub-sidebar-search"><div class="input-group input-group-sm"><button class="btn btn-sm btn-secondary" type="button" id="yendapub-sidebar-searchfilter" aria-expanded="false" title="'+YendaPub.t('search.filter')+'" aria-label="'+YendaPub.t('search.filter')+'"><i class="fas fa-filter" aria-hidden="true"></i></button><input id="yendapub-sidebar-searchfield" type="text" class="form-control" aria-label="'+YendaPub.t('search.panel')+'" placeholder="'+YendaPub.t('search.placeholder')+'" style="background-color: white;"></div><button type="button" id="yendapub-search-clear" class="fas fa-times-circle" title="'+YendaPub.t('search.clear')+'" aria-label="'+YendaPub.t('search.clear')+'"></button></div>', position: 'top'
		};
		var allviewspanel = { id: 'allviews', tab: '<i class="fa fa-images"></i>',
			pane: '<ul id="yendapub-allviewslist" class="yendapub-contentslist"></ul>',
			title: YendaPub.t('panel.allViews'), position: 'bottom'
		};
		var linkspanel = { id: 'linkspanel', tab: '<i class="fas fa-share-square"></i>',
			pane:
			'<br><div class="btn-group justify-content-center yendapub-linkssitestabs d-flex" role="group" aria-label="'+YendaPub.t('panel.linksLabel')+'">\
			  <button type="button" data-id="linkslist" class="btn btn-responsive btn-outline-primary active" aria-pressed="true"><i class="fas fa-sign-out-alt" aria-hidden="true"></i> '+YendaPub.t('panel.linksFrom')+'</button>\
			  <button type="button" data-id="siteslist" class="btn btn-responsive btn-outline-primary" aria-pressed="false"><i class="fas fa-sign-in-alt" aria-hidden="true"></i> '+YendaPub.t('panel.linksTo')+'</button>\
			</div>\
				<div id="yendapub-linkstab"><ul id="yendapub-linkslist" class="yendapub-contentslist"></ul></div>\
			       <div id="yendapub-sitestab"><ul id="yendapub-siteslist" class="yendapub-contentslist"></ul></div>',			
			title: YendaPub.t('panel.links'), position: 'bottom'
		};
		var infopanel = { id: 'infopanel', tab: '<i class="fas fa-info-circle"></i>',
			pane: 
			'<br><div class="btn-group justify-content-center yendapub-imprintinfotabs d-flex" role="group" aria-label="'+YendaPub.t('panel.infoLabel')+'">\
			  <button type="button" data-id="imprint" class="btn btn-responsive btn-outline-primary active" aria-pressed="true">'+YendaPub.t('panel.imprint')+'</button>\
			  <button type="button" data-id="about" class="btn btn-responsive btn-outline-primary" aria-pressed="false">'+YendaPub.t('panel.about')+'</button>\
			</div>\
			<div id="yendapub-imprintpanel"></div><div id="yendapub-aboutpanel">\
<h6>'+YendaPub.t('about.title')+'</h6>\
<strong>Copyright © 2026 <a href="https://skriptorium.org/">Prof. Dr. Jens-Martin Loebel</a></strong>.<br>\
Copyright © 2020 bitGilde IT Solutions UG (haftungsbeschränkt).<br>\
'+YendaPub.t('about.system')+'<br>\
<hr />\
			<img style="width:140px" class="float-start me-2" src="yendapub/img/yenda.png" alt="Yenda - Picture Knowledge" />\
'+YendaPub.t('about.yenda')+'<br><br>\
<a href="https://yenda.eu/" class="btn btn-outline-info btn-sm w-100 mt-2">'+YendaPub.t('about.more')+'</a><hr />\
			<img style="width:180px" class="float-start me-2" src="yendapub/img/hyperimage.png" alt="HyperImage" />\
'+YendaPub.t('about.hyperimage')+'\
<a href="https://hyperimage.ws/" class="btn btn-outline-info btn-sm w-100 mt-2">'+YendaPub.t('about.more')+'</a><hr />\
'+YendaPub.t('about.license')+'<br><p class="text-dark">'+YendaPub.t('about.version', {version: YendaPub.version})+'</p>\
			</div>',
			title: YendaPub.t('panel.info'), position: 'bottom'
		};
						
		YendaPub.controls.sidebar = L.control.sidebar({
		    autopan: false,
		    closeButton: true,
		    position: 'left',
		}).addTo(YendaPub.viewer)
		.addPanel(searchpanel).addPanel(allviewspanel).addPanel(linkspanel).addPanel(infopanel);
		$('.leaflet-sidebar-tabs a[href="#search"]').attr({'title': YendaPub.t('search.panel'), 'aria-label': YendaPub.t('search.panel')});

		$('#yendapub-siteslist').hide();
		// events
		// TODO update search
		$('#yendapub-search-clear').click(function() { $('#yendapub-sidebar-searchfield').val('').trigger('change'); });
		$('#yendapub-search-clear2').click(function() { $('#yendapub-sidebar-searchfield2').val('').trigger('change'); });
		$('#yendapub-sidebar-searchfield,#yendapub-sidebar-searchfield2').on('input propertychange paste change', function() {
			var clear = this.id == 'yendapub-sidebar-searchfield' ? '#yendapub-search-clear' : '#yendapub-search-clear2';
			if ( $(this).val().length > 0 ) $(clear).show(); else $(clear).hide();
			
			var search1 = $('#yendapub-sidebar-searchfield').val();
			var search2 = $('#yendapub-sidebar-searchfield2').val();
			var field1 = $('#yendapub-search-fieldfilter1').val();
			var field2 = $('#yendapub-search-fieldfilter2').val();
			
			YendaPub.performSearch(search1, field1, search2, field2);
		});
		$('#yendapub-sidebar-searchfilter').click(function(ev) {
			if ( YendaPub.state.filtersearch ) $(this).removeClass('btn-success'); else $(this).removeClass('btn-secondary');
			YendaPub.state.filtersearch = !YendaPub.state.filtersearch;
			$(this).attr('aria-expanded', String(YendaPub.state.filtersearch));
			if ( YendaPub.state.filtersearch ) {
				$(this).addClass('btn-success');
				$('#yendapub-searchoptions').css('height', '115px');
			} else {
				$(this).addClass('btn-secondary');
				$('#yendapub-searchoptions').css('height', '0px');
			}
			$('#yendapub-sidebar-searchfield').trigger('change');
		});
		$('#yendapub-search-fieldfilter1,#yendapub-search-fieldfilter2').change(function(ev) {
			if ( this.id == 'yendapub-search-fieldfilter1' ) {
				$('#yendapub-sidebar-searchfield').trigger('input');
			} else {
				$('#yendapub-sidebar-searchfield2').trigger('input');				
			}
		});
		$('.yendapub-linkssitestabs').find('button').click(function(ev) {
			$('.yendapub-linkssitestabs button').removeClass('active');
			$('.yendapub-linkssitestabs button').attr('aria-pressed', 'false');
			$(this).addClass('active');
			$(this).attr('aria-pressed', 'true');
			$('#yendapub-linkslist').hide();
			$('#yendapub-siteslist').hide();
			$('#yendapub-'+$(this).data('id')).show();
		})
		
		// setup text list
		if ( YendaPub.settings.textmenu.length > 0 ) {
			YendaPub.controls.sidebar.addPanel({ id: 'texts', tab: '<i class="fa fa-book"></i>',
				pane: '<ul id="yendapub-textlist" class="yendapub-sidebarlist"></ul>',
				title: YendaPub.t('panel.projectTexts'), position: 'top'
			});			
			YendaPub.settings.textmenu.forEach(function(text) {
				text.metadata.forEach(function(record) {
					var container = YendaPub._getSidebarItem(record, 'HIBase.content', 'fas fa-book');
					container.click(function() { YendaPub.controls.sidebar.close(); YendaPub.displayItem(text); });
					$('#yendapub-textlist').append(container);
				});
			});
		}		
/*
			'<div class="btn-group justify-content-center yendapub-grouptagtabs d-flex" role="group" aria-label="Gruppen und Tags">\
	  		<button type="button" data-id="grouplist" class="btn btn-responsive btn-outline-primary active"><i class="fas fa-folder"></i> Gruppen</button>\
	  						  <button type="button" data-id="taglist" class="btn btn-responsive btn-outline-primary"><i class="fas fa-tag"></i> Tags</button>\
	  						</div>\
				<div id="yendapub-grouptab"><ul id="yendapub-grouplist" class="yendapub-sidebarlist"></ul></div>\
			       <div id="yendapub-tagtab"><ul id="yendapub-taglist" class="yendapub-sidebarlist"></ul></div>',
*/
		
		// setup group list
		YendaPub.controls.sidebar.addPanel({ id: 'groups', tab: '<i class="fa fa-folder-open"></i>',
			pane: 
			'<ul id="yendapub-grouplist" class="yendapub-sidebarlist"></ul>',
			title: YendaPub.t('panel.groups'), position: 'top'
		});
		YendaPub.settings.groupmenu.forEach(function(group) {
			if ( group.contents.length == 0 ) return;
			group.metadata.forEach(function(record) {
				var container = YendaPub._getSidebarItem(record, 'HIBase.comment', 'fas fa-folder yendapub-hassizeinfo', group.contents.length);
				container.click(function() { YendaPub.controls.sidebar.close(); YendaPub.displayItem(group); });
				$('#yendapub-grouplist').append(container);					
			});
		});

		// setup tag list
		if ( YendaPub.settings.tagmenu.length > 0 ) {
			YendaPub.controls.sidebar.addPanel({ id: 'tags', tab: '<i class="fa fa-tag"></i>',
				pane: 
				'<ul id="yendapub-taglist" class="yendapub-sidebarlist"></ul>',
				title: YendaPub.t('panel.tags'), position: 'top'
			});
			YendaPub.settings.tagmenu.forEach(function(tag) {
				if ( tag.contents.length == 0 ) return;
				tag.metadata.forEach(function(record) {
					var container = YendaPub._getSidebarItem(record, 'HIBase.comment', 'fas fa-tag yendapub-hassizeinfo', tag.contents.length);
					container.click(function() { YendaPub.controls.sidebar.close(); YendaPub.displayItem(tag); });
					$('#yendapub-taglist').append(container);					
				});
			});
		}
		/*
		// events
		$('.yendapub-grouptagtabs').find('button').click(function(ev) {
			$('.yendapub-grouptagtabs button').removeClass('active');
			$(this).addClass('active');
			$('#yendapub-grouplist').hide();
			$('#yendapub-taglist').hide();
			$('#yendapub-'+$(this).data('id')).show();
		})
		*/
		
		// setup light tables
		if ( YendaPub.settings.lighttablemenu.length > 0 ) {
			YendaPub.controls.sidebar.addPanel({ id: 'lighttables', tab: '<i class="fas fa-chalkboard"></i>',
				pane: '<ul id="yendapub-lighttablelist" class="yendapub-sidebarlist"></ul>',
				title: YendaPub.t('panel.lightTables'), position: 'top'
			});			
			YendaPub.settings.lighttablemenu.forEach(function(table) {
				table.metadata.forEach(function(record) {
					var container = YendaPub._getSidebarItem(record, 'HIBase.comment', 'fas fa-object-group yendapub-hassizeinfo', table.frames.length);
					container.click(function() { YendaPub.controls.sidebar.close(); YendaPub.displayItem(table); });
					$('#yendapub-lighttablelist').append(container);
				});
			});
		}
		$('.leaflet-sidebar-close')
		.attr({'title': YendaPub.t('chrome.closePanel'), 'aria-label': YendaPub.t('chrome.closePanel'), 'role': 'button', 'tabindex': '0'})
		.on('keydown', function(event) {
			if ( event.key !== 'Enter' && event.key !== ' ' ) return;
			event.preventDefault();
			$(this).trigger('click');
		});
		
		// setup imprint
		var imprint = '';
		if ( YendaPub.settings.imprint ) {
			Object.keys(YendaPub.settings.imprint).forEach(function(uilang) {
				imprint += '<span class="yendapub-imprint yendapub-imprint-'+YendaPub._escapeHTMLText(uilang)+' yendapub-uilang yendapub-uilang-'+YendaPub._escapeHTMLText(uilang)+'">'+YendaPub._sanitizeHTML(YendaPub.settings.imprint[uilang])+'</span>';
			});
		} else {
			imprint = '<span class="yendapub-imprint yendapub-uilang yendapub-uilang-'+YendaPub.state.uilang+'">'+YendaPub.t('imprint.empty')+'</span>';
		}
		$('#yendapub-imprintpanel').html(imprint);
		$('.yendapub-imprintinfotabs').find('button').click(function(ev) {
			$('.yendapub-imprintinfotabs button').removeClass('active');
			$('.yendapub-imprintinfotabs button').attr('aria-pressed', 'false');
			$(this).addClass('active');
			$(this).attr('aria-pressed', 'true');
			$('#yendapub-imprintpanel').hide();
			$('#yendapub-aboutpanel').hide();
			$('#yendapub-'+$(this).data('id')+'panel').show();
		});
		
		// setup language switcher
		YendaPub.controls.langswitcher = $('#yendapub-langswitcher');
		YendaPub.controls.langswitcher.on('click', function() {YendaPub.switchLanguage();});
		if ( YendaPub.data.languages.length > 1 ) {
			var langitem = $(YendaPub.controls.langswitcher.find('span')[0]);
			YendaPub.data.languages.forEach(function(lang) {
				langitem.append('<span class="yendapub-lang yendapub-lang-'+YendaPub._escapeHTMLText(lang)+'">'+YendaPub._escapeHTMLText(lang.toUpperCase())+'</span>');
			});
			YendaPub.controls.langswitcher.show();
		} else YendaPub.controls.langswitcher.hide();
		
		// setup search fields
		// TODO refactor
		$('#yendapub-search-fieldfilter1,#yendapub-search-fieldfilter2').append('<option value="title">'+YendaPub.t('search.field.title')+'</option>');
		$('#yendapub-search-fieldfilter1,#yendapub-search-fieldfilter2').append('<option value="source">'+YendaPub.t('search.field.source')+'</option>');
		$('#yendapub-search-fieldfilter1,#yendapub-search-fieldfilter2').append('<option value="annotation">'+YendaPub.t('search.field.annotation')+'</option>');
		$('#yendapub-search-fieldfilter1,#yendapub-search-fieldfilter2').append('<option value="content">'+YendaPub.t('search.field.content')+'</option>');
		$('#yendapub-search-fieldfilter1,#yendapub-search-fieldfilter2').append('<hr>');

		Object.keys(YendaPub.data.templates).forEach(function(templatekey) {
			var template = YendaPub.data.templates[templatekey];
			if ( templatekey == 'HIBase' ) return;
			template.entries.forEach(function(entry) {
				if ( (templatekey+'.'+entry.tagname) == YendaPub.settings.objectannotation ) return;
				// TODO refactor languages
				$('#yendapub-search-fieldfilter1,#yendapub-search-fieldfilter2')
				.append('<option value="'+YendaPub._escapeHTMLText(templatekey+'.'+entry.tagname)+'">'+YendaPub._escapeHTMLText(YendaPub._getDisplayName(entry, YendaPub.state.uilang))+'</option>');
			});
		});

		
	}
	
	YendaPub._migrateIDs = function() {
		$('.yendapub-textcontent').empty();
		Object.keys(YendaPub.data.items).forEach(function(key) {
			var item = YendaPub.data.items[key];
			switch (item.base) {
			case 'YLLayer':
				$('.yendapub-textcontent').append('mv L'+item.id+'_thumb.jpg '+item.uuid+'_thumb.jpg<br>');
				break;
			case 'YLView':
				$('.yendapub-textcontent').append('mv V'+item.id+'.jpg '+item.uuid+'.jpg<br>');
				$('.yendapub-textcontent').append('mv V'+item.id+'_thumb.jpg '+item.uuid+'_thumb.jpg<br>');
				$('.yendapub-textcontent').append('mv V'+item.id+'_prev.jpg '+item.uuid+'_prev.jpg<br>');
				$('.yendapub-textcontent').append('mv V'+item.id+'_1.jpg '+item.uuid+'_1.jpg<br>');
				$('.yendapub-textcontent').append('mv V'+item.id+'_2.jpg '+item.uuid+'_2.jpg<br>');
				$('.yendapub-textcontent').append('mv V'+item.id+'_3.jpg '+item.uuid+'_3.jpg<br>');
				$('.yendapub-textcontent').append('mv V'+item.id+'_4.jpg '+item.uuid+'_4.jpg<br>');
				$('.yendapub-textcontent').append('mv V'+item.id+'_5.jpg '+item.uuid+'_5.jpg<br>');
				$('.yendapub-textcontent').append('mv V'+item.id+'_6.jpg '+item.uuid+'_6.jpg<br>');
				$('.yendapub-textcontent').append('mv V'+item.id+'_7.jpg '+item.uuid+'_7.jpg<br>');
				break;
			}
		});
	}
	
	YendaPub._initSettings = function() {
		if ( !YendaPub.settings ) YendaPub.settings = Object.assign({}, YendaPub.defsettings);
		Object.keys(YendaPub.defsettings).forEach(function(key) {
			if ( !YendaPub.settings[key] ) YendaPub.settings[key] = YendaPub.defsettings[key];
		});

		var menus = {'textmenu':'texts', 'groupmenu':'groups', 'tagmenu':'tags', 'lighttablemenu':'tables'};
		// init menu entries
		Object.keys(menus).forEach(function(key) {
			var menu = [];
			var data = menus[key];
			if ( !YendaPub.settings[key] ) YendaPub.settings[key] = YendaPub.data[data];
			else {
				YendaPub.settings[key].forEach(function(id) {
					var item = YendaPub.findItem(id);
					if ( item ) menu.push(item);
				});
				YendaPub.settings[key] = menu;
			}
		})		
	}
	
	YendaPub.init = function(element, projdata, uilang) {
		YendaPub.data = projdata;
		YendaPub.state.emptyReason = null;
		YendaPub.state.item = null;
		YendaPub.state.curView = null;
		YendaPub.state.curLayer = null;
		YendaPub.state.loaded = false;
		YendaPub.setUILanguage(uilang);
		if ( YendaPub.settings && YendaPub.settings.template ) YendaPub.template = YendaPub.settings.template;
		else YendaPub.template = YendaPub.defsettings.template;
		
		YendaPub.container = element;
//		$(YendaPub.container).attr('style', $('#yenda-publication').attr('style')+';position: relative !important');
		$(YendaPub.container).html(YendaPub.template);
				
		var t0 = performance.now();
		YendaPub._setupProjectData();
		YendaPub._initSettings();
		YendaPub._setupUI();
		// Re-clicking an already-current fragment does not emit hashchange.
		$(document).off('click.yendaLayerRefocus').on('click.yendaLayerRefocus', 'a[href^="#"]', function(event) {
			if ( event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ) return;
			if ( !$(YendaPub.container)[0].contains(this) && !this.closest('.yendapub-layer-tooltip') ) return;
			var item = YendaPub.findItem(this.getAttribute('href').slice(1));
			if ( item && item === YendaPub.state.curLayer && item === YendaPub.state.item ) {
				event.preventDefault(); YendaPub.displayItem(item);
			}
		});
		YendaPub.setLanguage(YendaPub.data.lang);
		YendaPub.setUILanguage(YendaPub.state.uilang);
		var t1 = performance.now();
		if (YendaPub.settings.debug) console.log("Setting up project data took " + (t1 - t0) + " milliseconds.");		

		YendaPub.state.item = null;
		if ( 'onhashchange' in window ) {
			$(window).off('hashchange.yendaPublication').on( 'hashchange.yendaPublication', function(ev) {
				var id = location.hash.substring(1);
				if ( !id || id.length == 0 ) if ( !YendaPub.state.item ) {
					YendaPub.displayItem(YendaPub.data.start);
					return;
				} else return;
				if ( YendaPub.state.item && (YendaPub.state.item.id == id || YendaPub.state.item.uuid == id ) ) return;
				YendaPub.displayItem(id);
			});
			$(window).trigger("hashchange");
		} else YendaPub.displayItem(YendaPub.data.start);
		console.log("Yenda::Publication:Ready", projdata);
	}
	
	window.YendaPub = YendaPub;	
})));
