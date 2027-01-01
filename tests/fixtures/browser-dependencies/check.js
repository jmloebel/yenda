import LayerSmartSelectionTool from '/js/gui/LayerSmartSelectionTool.js';

if (document.readyState !== 'complete') await new Promise(resolve => window.addEventListener('load', resolve, {once: true}));
const results = document.querySelector('#results');
async function check(name, run) {
    const item = document.createElement('li'); results.append(item);
    try { await run(); item.textContent = `PASS: ${name}`; }
    catch (error) { item.textContent = `FAIL: ${name}: ${error.message}`; console.error(error); }
}
await check('jQuery / Summernote rich-text toolbar and formatting', () => {
    $('#richtext').summernote({height: 100, toolbar: [['style', ['bold', 'italic', 'underline']]]});
    if (!document.querySelector('.note-toolbar button')) throw new Error('Toolbar missing');
    $('#richtext').summernote('code', '<p><b>Research</b><br><i>Annotation</i></p>');
    if (!$('#richtext').summernote('code').includes('<b>Research</b>')) throw new Error('Formatting lost');
});
await check('Mirador initializes its real source-built viewer and imports configuration', async () => {
    const frame = document.querySelector('#mirador');
    if (frame.contentDocument.readyState !== 'complete') await new Promise(resolve => frame.addEventListener('load', resolve, {once: true}));
    if (!await frame.contentWindow.miradorReady) throw new Error('Viewer/configuration missing');
});
await check('same-origin MediaPipe SDK, verified MagicTouch model and real segmentation masks', async () => {
    const image = document.querySelector('#image'); const ctx = image.getContext('2d');
    ctx.fillStyle = '#eeeeee'; ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = '#9e3b26'; ctx.fillRect(64, 40, 128, 176);
    const tool = new LayerSmartSelectionTool();
    try {
        const segmenter = await tool._ensureMediaPipeSegmenter();
        if (!segmenter) throw new Error('Application segmenter initialization failed');
        const result = segmenter.segment(image, {keypoint: {x: 0.5, y: 0.5}});
        try {
            const mask = result.categoryMask ?? result.confidenceMasks?.[0];
            if (!mask || mask.width < 1 || mask.height < 1) throw new Error('No inference mask');
            const pixels = result.categoryMask ? mask.getAsUint8Array() : mask.getAsFloat32Array();
            if (pixels.length !== mask.width * mask.height || !pixels.some(value => value > 0)) throw new Error('Empty mask');
        } finally { result.close(); }
    } finally { tool.dispose(); }
});
document.title = [...results.children].every(item => item.textContent.startsWith('PASS:'))
    ? 'PASS — Yenda browser dependencies' : 'FAIL — Yenda browser dependencies';
