import createMerge from '@fastify/deepmerge';

// Mirador uses only deepmerge(a, b) and its arrayMerge overwrite option.
// Keep that contract while replacing the unpatched deepmerge dependency;
// do not change the installed Mirador sources or silently accept new options.
const reactElement = Symbol.for('react.element');
const reactTransitionalElement = Symbol.for('react.transitional.element');
const isMergeableObject = value => value !== null && typeof value === 'object'
    && !(value instanceof Date) && !(value instanceof RegExp)
    && value.$$typeof !== reactElement && value.$$typeof !== reactTransitionalElement;
const merge = createMerge({symbols: true, isMergeableObject});

export default function miradorMerge(target, source, options = {}) {
    if (Object.keys(options).some(key => key !== 'arrayMerge')
        || (options.arrayMerge !== undefined && typeof options.arrayMerge !== 'function')) {
        throw new TypeError('Unsupported Mirador merge option; review the compatibility adapter.');
    }
    if (!options.arrayMerge) return merge(target, source);
    return createMerge({
        symbols: true,
        isMergeableObject,
        mergeArray: tools => (left, right) => options.arrayMerge(left, right, {
            isMergeableObject,
            cloneUnlessOtherwiseSpecified: tools.clone,
        }),
    })(target, source);
}
