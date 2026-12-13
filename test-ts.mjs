import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const astPath = require.resolve('typescript/dist/ast/index.js');
console.log(astPath);
const ast = require(astPath);
console.log(Object.keys(ast).sort().slice(0, 50));
console.log('createSourceFile?', typeof ast.createSourceFile);
console.log('SyntaxKind?', typeof ast.SyntaxKind);
