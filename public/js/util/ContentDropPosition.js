/** Resolve an insertion edge in DOM order, using viewport-relative item bounds. */
export function contentDropPosition(rectangles, point, displayStyle = 'icon') {
	if ( !Array.isArray(rectangles) || !Number.isFinite(point?.x) || !Number.isFinite(point?.y) ) return null;
	if ( rectangles.length === 0 ) return {index: 0, insertAfter: false};
	if ( rectangles.some(rect => !rect || !['left', 'right', 'top', 'bottom'].every(key => Number.isFinite(rect[key]))
		|| rect.right <= rect.left || rect.bottom <= rect.top) ) return null;
	const before = index => ({index, insertAfter: false});
	const after = index => ({index, insertAfter: true});
	if ( displayStyle === 'list' ) {
		const index = rectangles.findIndex(rect => point.y < (rect.top + rect.bottom) / 2);
		return index < 0 ? after(rectangles.length - 1) : before(index);
	}

	// Inline cards may wrap and have different heights. Gaps belong to the
	// nearest row; leading whitespace means "before", never an implicit append.
	const rows = [];
	for ( let index = 0; index < rectangles.length; index++ ) {
		const rect = rectangles[index];
		let row = rows[rows.length - 1];
		if ( !row || rect.top >= row.bottom - 1 ) {
			row = {top: rect.top, bottom: rect.bottom, indexes: []};
			rows.push(row);
		}
		row.top = Math.min(row.top, rect.top);
		row.bottom = Math.max(row.bottom, rect.bottom);
		row.indexes.push(index);
	}
	if ( point.y < rows[0].top ) return before(0);
	if ( point.y > rows[rows.length - 1].bottom ) return after(rectangles.length - 1);
	let rowIndex = rows.findIndex((row, index) => index === rows.length - 1
		|| point.y < (row.bottom + rows[index + 1].top) / 2);
	const row = rows[rowIndex];
	const index = row.indexes.find(index => point.x < (rectangles[index].left + rectangles[index].right) / 2);
	return index === undefined ? after(row.indexes[row.indexes.length - 1]) : before(index);
}
