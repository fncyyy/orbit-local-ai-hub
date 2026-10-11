'use strict';

// Bound the recursive upstream walkers, including caller-provided ASTs.
const MAX_DEPTH = 128;
const MAX_NODES = 100000;

const depthError = () => Object.assign(new SyntaxError('Brace pattern exceeds the maximum nesting depth (128)'), { code: 'ERR_BRACE_DEPTH' });

const assertAst = ast => {
  const pending = [[ast, 0, false]];
  const active = new WeakSet();
  let count = 0;
  while (pending.length) {
    const [node, depth, leaving] = pending.pop();
    if (leaving) {
      active.delete(node);
      continue;
    }
    if (!node || typeof node !== 'object') throw new TypeError('Expected an AST node');
    if (node.value !== undefined && typeof node.value !== 'string') throw new TypeError('Expected AST value to be a string');
    if (depth > MAX_DEPTH) throw depthError();
    if (active.has(node)) throw new SyntaxError('Brace AST contains a cycle');
    active.add(node);
    pending.push([node, depth, true]);
    if (++count > MAX_NODES) throw new SyntaxError('Brace AST exceeds the maximum node count');
    // expand() follows parent pointers independently of child traversal.
    const ancestors = new WeakSet();
    let ancestor = node.parent;
    let parentDepth = 0;
    while (ancestor && typeof ancestor === 'object') {
      if (ancestors.has(ancestor)) throw new SyntaxError('Brace AST contains a parent cycle');
      if (++parentDepth > MAX_DEPTH) throw depthError();
      ancestors.add(ancestor);
      ancestor = ancestor.parent;
    }
    if (node.nodes) {
      if (!Array.isArray(node.nodes)) throw new TypeError('Expected AST nodes to be an array');
      for (const child of node.nodes) pending.push([child, depth + 1, false]);
    }
  }
};

module.exports = { MAX_DEPTH, depthError, assertAst };
