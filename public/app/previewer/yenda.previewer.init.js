function getParam(param) {
	var keyvalues = window.location.search.substring(1).split('&');
	
	var result = null;
	keyvalues.forEach(function(kv) {
		if (kv == null || kv.length === 0) return;
		var pair = kv.split('=');
		if ( pair && pair.length >= 1 && pair[0] == param ) {
			result = pair.length > 1 ? decodeURIComponent(pair.slice(1).join('=').replace(/\+/g, '%20')) : '';
		}
	})
	
	return result;
}

function getAPIBaseURL() {
	var apiBase = getParam('apiBase');
	if (apiBase != null && apiBase.length > 0) {
		try {
			var absoluteAPIBase = new URL(apiBase, window.location.href);
			absoluteAPIBase.search = '';
			absoluteAPIBase.hash = '';
			if (!absoluteAPIBase.pathname.endsWith('/')) absoluteAPIBase.pathname += '/';
			return absoluteAPIBase.toString();
		} catch (error) {
			console.log('Yenda::Publication:INVALID API BASE', error);
		}
	}

	var fallbackAPIBase = new URL('../../../api/legacy/', window.location.href);
	fallbackAPIBase.search = '';
	fallbackAPIBase.hash = '';
	return fallbackAPIBase.toString();
}

function getPublicationSettingsURL(projectID) {
	return new URL('publication/' + projectID + '/yendapub.settings.json', getAPIBaseURL()).toString();
}

function getPublicationDataURL(projectID) {
	return new URL('publication/' + projectID + '/projectdata.json', getAPIBaseURL()).toString();
}

function appendQueryParam(url, key, value) {
	if (url == null || value == null || value === '') return url;
	var normalizedURL = new URL(url, window.location.href);
	normalizedURL.searchParams.set(key, value);
	return normalizedURL.toString();
}

var projectID = parseInt(getParam('project')) > 0 ? parseInt(getParam('project')) : 0;
var token = getParam('token');
var previewSession = getParam('session') || '';
var settingsURL = getPublicationSettingsURL(projectID);
var fallbackDatafileURL = getPublicationDataURL(projectID);
var previewLanguage = typeof YendaPubLocalization !== 'undefined'
	? YendaPubLocalization.normalizeLocale(getParam('lang'))
	: (getParam('lang') === 'en' ? 'en' : 'de');

document.documentElement.lang = previewLanguage;
if (typeof YendaPubLocalization !== 'undefined') {
	document.title = YendaPubLocalization.t(previewLanguage, 'document.title');
}

function getPreviewMessage(key, replacements) {
	if (typeof YendaPubLocalization !== 'undefined') {
		return YendaPubLocalization.t(previewLanguage, 'boot.' + key, replacements);
	}
	return key;
}

function formatByteSize(bytes) {
	var size = Math.max(0, Number(bytes) || 0);
	if (size < 1024) return Math.round(size) + ' B';
	if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
	return (size / (1024 * 1024)).toFixed(1) + ' MB';
}

function updateLoadingMessage(message) {
	var status = document.getElementById('yendapub-init-status');
	if (status) status.textContent = message;
	reportPreviewStatus('loading', message);
}

function createProgressReporter() {
	var lastReport = 0;
	return function(progress) {
		var now = Date.now();
		if (now - lastReport < 1000 && (!progress.lengthComputable || progress.loaded < progress.total)) return;
		lastReport = now;
		var replacements = {loaded: formatByteSize(progress.loaded)};
		var messageKey = 'dataProgressUnknown';
		if (progress.lengthComputable && progress.total > 0) {
			replacements.total = formatByteSize(progress.total);
			messageKey = 'dataProgress';
		}
		updateLoadingMessage(getPreviewMessage(messageKey, replacements));
	};
}

function getDataLoadFailureMessage(error) {
	if (error && error.code === 'timeout') return getPreviewMessage('dataTimeout');
	if (error && error.code === 'http' && (error.status === 401 || error.status === 403)) {
		return getPreviewMessage('dataUnauthorized');
	}
	return getPreviewMessage('dataFailed');
}

function reportPreviewStatus(status, message) {
	if (window.parent === window) return;
	window.parent.postMessage({
		type: 'yenda:publication-preview',
		status: status,
		projectId: projectID,
		session: previewSession,
		message: message || ''
	}, window.location.origin);
}

function showPreviewFailure(message) {
	var publication = document.getElementById('yenda-publication');
	publication.innerHTML = '';
	var failure = document.createElement('div');
	failure.setAttribute('role', 'alert');
	failure.style.cssText = 'box-sizing:border-box;max-width:680px;margin:10vh auto;padding:1.5rem;border:1px solid #9d3f47;border-radius:8px;background:#fff3f4;color:#491217;font:16px/1.5 sans-serif;';
	var title = document.createElement('strong');
	title.textContent = getPreviewMessage('failureTitle');
	var detail = document.createElement('p');
	detail.style.margin = '0.75rem 0 0';
	detail.textContent = message;
	failure.appendChild(title);
	failure.appendChild(detail);
	publication.appendChild(failure);
	reportPreviewStatus('error', message);
}

requirejs.config({
	baseUrl: 'yendapub/js/libs',
        waitSeconds: 30,
	paths: {
		"jquery": 					'jquery.min',
		"bootstrap":					'bootstrap.bundle.min',
		"leaflet":					'leaflet/leaflet',
		"leaflet-customcontrol":			'leaflet/plugins/custom/Leaflet.Control.Custom',
		"leaflet-sidebar":				'leaflet/plugins/sidebar/js/leaflet-sidebar.min',
		"elasticlunr":					'elasticlunr.min',
		"settings":					settingsURL,
		"YendaPub":					'../yenda.pub.main',
		"dompurify": 'purify.min',
		"YendaPubSafety": '../yenda.pub.safety',
	},
	shim: {
	    'leaflet-customcontrol': { deps: ['leaflet'], },
	    'leaflet-sidebar': { deps: ['leaflet'], },
	    'bootstrap': { deps: ['jquery'], },
	}
});

function loadCSS(url) {
    var link = document.createElement("link");
    link.type = "text/css";
    link.rel = "stylesheet";
    link.href = url;
    document.getElementsByTagName("head")[0].appendChild(link);
}

// init Yenda publication
document.getElementById('yenda-publication').innerHTML = '<div id="yendapub-init" style="margin:auto;"><img src="yendapub/img/hyperimage.png" alt="HyperImage" /><br><br><span id="yendapub-init-status"></span><div class="progress"><div class="progress-bar progress-bar-striped progress-bar-animated" role="progressbar" aria-valuenow="100" aria-valuemin="0" aria-valuemax="100" style="width: 100%"></div></div><img src="yendapub/img/yenda.png" alt="Yenda - Picture Knowledge" /></div>'
updateLoadingMessage(getPreviewMessage('loadingData'));

// load required stylesheets
loadCSS('yendapub/js/libs/bootstrap.min.css');
loadCSS('yendapub/js/libs/fontawesome/css/all.min.css');
loadCSS('yendapub/js/libs/fontawesome/css/v4-shims.min.css');
loadCSS('yendapub/js/libs/fontawesome/css/v5-font-face.min.css');
loadCSS('yendapub/js/libs/leaflet/leaflet.css');
loadCSS('yendapub/js/libs/leaflet/plugins/sidebar/css/leaflet-sidebar.min.css');
loadCSS('yendapub/css/yenda.pub.css');

// load application and libraries
if (projectID <= 0) {
	showPreviewFailure(getPreviewMessage('invalidProject'));
} else if (token == null || token.length === 0) {
	showPreviewFailure(getPreviewMessage('missingToken'));
} else {
	updateLoadingMessage(getPreviewMessage('settingsLoading'));
	require(['jquery',
	'bootstrap',
	'leaflet', 'leaflet-customcontrol', 'leaflet-sidebar', 
	'elasticlunr', 
	'YendaPub',
	'text',
	'text!settings',
	'domReady'
], function (jquery, bootstrap, leaflet, leafletcustom, leafeletsidebar, elasticlunr, yenda, text, pubsettings, domReady) { domReady(function () {
	  // Bootstrap registers as an AMD module under RequireJS. The publication
	  // runtime uses its native component API for manually controlled tooltips.
	  window.bootstrap = bootstrap;
	
	  console.log("Yenda::Publication:Init");
	  console.log("Yenda::Publication:version = "+YendaPub.version);
	  
	  try {
		  YendaPub.settings = JSON.parse(pubsettings); // TODO catch settings syntax error
		  // attach token information
		  YendaPub.settings.datafile = appendQueryParam(YendaPub.settings.datafile, 'token', token);
		  YendaPub.settings.token = token;
	  } catch(er) {
		  console.log("Yenda::Publication:ERROR PARSING USER SETTINGS - reverting to default");
		  YendaPub.settings = {"datafile": appendQueryParam(fallbackDatafileURL, 'token', token)};
		  YendaPub.settings.token = token;
	  }
	  
	  window.elasticlunr = elasticlunr;
	  
	  
	  
	  if (typeof YendaPreviewDataLoader === 'undefined') {
		  showPreviewFailure(getPreviewMessage('resourcesFailed'));
		  return;
	  }

	  updateLoadingMessage(getPreviewMessage('dataPreparing'));
	  YendaPreviewDataLoader.load(YendaPub.settings.datafile, {
		  onProgress: createProgressReporter()
	  }).then(function (data) {
		  updateLoadingMessage(getPreviewMessage('dataProcessing'));
		  try {
			  var projdata = JSON.parse(data);
			  YendaPub.init('#yenda-publication', projdata, previewLanguage);
			  reportPreviewStatus('ready', getPreviewMessage('ready'));
		  } catch (error) {
			  console.log('Yenda::Publication:INVALID PROJECT DATA', error);
			  showPreviewFailure(getPreviewMessage('invalidData'));
		  }
	  }, function (error) {
		  console.log('Yenda::Publication:PROJECT DATA FAILED', {
			  code: error && error.code ? error.code : 'unknown',
			  status: error && error.status ? error.status : 0
		  });
		  showPreviewFailure(getDataLoadFailureMessage(error));
	  });

	  
  });
}, function(error) {
	console.log("Yenda::Publication:INIT FAILED WITH ERROR", error);
	showPreviewFailure(getPreviewMessage('resourcesFailed'));
});
}
