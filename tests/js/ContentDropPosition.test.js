import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
import {contentDropPosition} from '../../public/js/util/ContentDropPosition.js';
import GroupContentsView from '../../public/js/gui/views/GroupContentsView.js';
import YLContentList from '../../public/js/gui/YLContentList.js';
import YLQuickInfo from '../../public/js/model/YLQuickInfo.js';
import YLGroupBrowser from '../../public/js/components/YLGroupBrowser.js';

const rect = (left, top, width=90, height=110) => ({left, top, right:left+width, bottom:top+height});
const cards = [rect(10,20),rect(110,20)];
const order = (moving, position, ids=[1,2]) => YLGroupBrowser.prototype._buildReorderedIDs(ids, moving, position.index, position.insertAfter);

test('two-card reordering uses horizontal insertion, including the leading margin and lower card half', () => {
	for (const x of [5,10,30,54]) {
		for (const y of [20,70,125]) {
			const position=contentDropPosition(cards,{x,y});
			assert.deepEqual(position,{index:0,insertAfter:false});
			assert.deepEqual(order([2],position),[2,1]);
		}
	}
	assert.deepEqual(order([1],contentDropPosition(cards,{x:210,y:70})),[2,1]);
	assert.deepEqual(order([1],contentDropPosition(cards,{x:5,y:150})),[2,1], 'empty space below the last row appends');
	assert.deepEqual(order([2],contentDropPosition(cards,{x:160,y:10})),[2,1], 'space above the first row prepends');
});

test('wrapped cards, row gaps and multi-selection preserve DOM order and complete membership', () => {
	const wrapped=[...cards,rect(10,140),rect(110,140)];
	assert.deepEqual(contentDropPosition(wrapped,{x:5,y:200}),{index:2,insertAfter:false});
	assert.deepEqual(contentDropPosition(wrapped,{x:210,y:134}),{index:1,insertAfter:true});
	assert.deepEqual(contentDropPosition(wrapped,{x:5,y:136}),{index:2,insertAfter:false});
	assert.deepEqual(order([3,4],contentDropPosition(wrapped,{x:5,y:80}),[1,2,3,4]),[3,4,1,2]);
	const unequal=[rect(10,20,90,110),rect(110,40,90,90),rect(10,140)];
	assert.deepEqual(contentDropPosition(unequal,{x:120,y:50}),{index:1,insertAfter:false});
	assert.deepEqual(contentDropPosition(cards.map(r=>({...r,top:r.top-50,bottom:r.bottom-50})),{x:5,y:30}),{index:0,insertAfter:false}, 'scrolled viewport bounds');
});

test('list rows use vertical insertion and invalid geometry never guesses a write destination', () => {
	const rows=[rect(10,20,500,44),rect(10,70,500,44)];
	assert.deepEqual(order([2],contentDropPosition(rows,{x:480,y:25},'list')),[2,1]);
	assert.deepEqual(order([1],contentDropPosition(rows,{x:15,y:110},'list')),[2,1]);
	assert.deepEqual(contentDropPosition([],{x:0,y:0}),{index:0,insertAfter:false});
	for (const point of [{x:NaN,y:0},{x:0},{x:Infinity,y:0},null]) assert.equal(contentDropPosition(cards,point),null);
	for (const invalid of [[rect(0,0,0,10)],[{left:0,top:0,right:NaN,bottom:10}],null]) assert.equal(contentDropPosition(invalid,{x:1,y:1}),null);
});

test('real content-view routing and marker use the same scoped insertion edge and clear on refusal', t => {
	const dom=new JSDOM('<!doctype html><body></body>',{runScripts:'outside-only'});
	dom.window.eval(readFileSync(new URL('../../public/libs/jquery.min.js',import.meta.url),'utf8'));
	const previous=globalThis.$;globalThis.$=dom.window.$;
	t.after(()=>{globalThis.$=previous;dom.window.close();});
	const list=new YLContentList(null,{autoLoadPreviews:false});
	list.contents=[1,2].map(baseID=>new YLQuickInfo({baseID,title:String(baseID),type:'HIText',preview:''}));
	list.itemUIs.forEach((ui,index)=>{ui.ui[0].getBoundingClientRect=()=>cards[index];});
	const view=Object.create(GroupContentsView.prototype);
	view._contents=list.contents;view._ui={list,content:$('<div></div>').append(list.ui)};
	view._currentGroup={id:10};view._loading=false;view._busy=false;
	let allowed=true;const drops=[];
	view.emitIntent=(intent,payload)=>intent==='group-contents-dragover'?(allowed?'move':false):drops.push(payload);
	const event=(x,y)=>({originalEvent:{clientX:x,clientY:y,dataTransfer:{}},preventDefault(){this.prevented=true;},stopPropagation(){}});
	const leading=event(5,120);view._handleDragOver(leading);
	assert.equal(leading.prevented,true);assert.equal(leading.originalEvent.dataTransfer.dropEffect,'move');
	assert.equal(list.itemUIs[0].ui.hasClass('yl-groupcontents-drop-before'),true);
	view._handleDrop(leading);assert.equal(drops.length,1);assert.equal(drops[0].index,0);assert.equal(drops[0].insertAfter,false);
	assert.equal(list.ui.find('.yl-groupcontents-drop-target').length,0);
	view._handleDragOver(event(190,100));assert.equal(list.itemUIs[1].ui.hasClass('yl-groupcontents-drop-after'),true);
	view._handleDragOver(event(120,100));assert.equal(list.itemUIs[1].ui.hasClass('yl-groupcontents-drop-before'),true);
	assert.equal(list.itemUIs[1].ui.hasClass('yl-groupcontents-drop-after'),false);
	allowed=false;view._handleDrop(leading);assert.equal(drops.length,1);assert.equal(list.ui.find('.yl-groupcontents-drop-target').length,0);
	allowed=true;view._busy=true;view._handleDrop(leading);assert.equal(drops.length,1);
	view._busy=false;view._contents=[];view._handleDrop(leading);assert.equal(drops.length,1,'changed list rejected');
});
