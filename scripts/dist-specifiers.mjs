// Спецификаторы модулей из файла по настоящему AST typescript — чистый модуль,
// при импорте ничего не запускает. Вырезание комментариев регуляркой не годится:
// строковые литералы и комментарии спецификаторов не производят.

import ts from 'typescript';

/**
 * @typedef {'module' | 'reference-path' | 'reference-types' | 'reference-lib'} SpecifierKind
 */

/**
 * @typedef {Object} ModuleSpecifier
 * @property {string} specifier
 * @property {number} line
 * @property {SpecifierKind} kind
 */

/**
 * Triple-slash-директивы — не узлы AST: их ссылки sourceFile отдаёт отдельными
 * списками, а pos указывает на имя файла внутри комментария.
 * @param {import('typescript').SourceFile} source
 * @param {readonly import('typescript').FileReference[]} references
 * @param {SpecifierKind} kind
 * @param {ModuleSpecifier[]} found
 * @returns {void}
 */
function pushReferences(source, references, kind, found) {
  for (const reference of references) {
    const { line } = source.getLineAndCharacterOfPosition(reference.pos);
    found.push({ specifier: reference.fileName, line: line + 1, kind });
  }
}

/**
 * Собирает модульные спецификаторы текста модуля: статические импорты и
 * реэкспорты, динамические import('…') со строковым литералом, require('…'),
 * import.defer('…'), import('pkg') в типовой позиции, внешние
 * import x = require('…') и triple-slash-директивы-ссылки.
 * @param {string} fileName имя файла — только подсказка парсеру
 * @param {string} text
 * @returns {readonly ModuleSpecifier[]}
 */
export function collectModuleSpecifiers(fileName, text) {
  // ScriptKind.JS: декларации (*.d.ts) парсятся тем же парсером — type-only
  // импорты дают тот же узел со строковым moduleSpecifier
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.ESNext,
    /* setParentNodes */ false,
    ts.ScriptKind.JS,
  );
  /** @type {ModuleSpecifier[]} */
  const found = [];

  pushReferences(source, source.referencedFiles, 'reference-path', found);
  pushReferences(source, source.typeReferenceDirectives, 'reference-types', found);
  pushReferences(source, source.libReferenceDirectives, 'reference-lib', found);

  /**
   * @param {import('typescript').StringLiteralLike} literal
   * @returns {void}
   */
  function push(literal) {
    const { line } = source.getLineAndCharacterOfPosition(literal.getStart(source));
    found.push({ specifier: literal.text, line: line + 1, kind: 'module' });
  }

  /**
   * @param {import('typescript').Node} node
   * @returns {void}
   */
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const moduleSpecifier = node.moduleSpecifier;
      if (ts.isStringLiteral(moduleSpecifier)) {
        push(moduleSpecifier);
      }
    } else if (ts.isExportDeclaration(node)) {
      const moduleSpecifier = node.moduleSpecifier;
      if (moduleSpecifier !== undefined && ts.isStringLiteral(moduleSpecifier)) {
        push(moduleSpecifier);
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      const { moduleReference } = node;
      if (ts.isExternalModuleReference(moduleReference)) {
        const expression = moduleReference.expression;
        if (ts.isStringLiteral(expression)) {
          push(expression);
        }
      }
    } else if (ts.isCallExpression(node)) {
      const first = node.arguments[0];
      const expression = node.expression;
      const dynamicImport = expression.kind === ts.SyntaxKind.ImportKeyword;
      // import.defer('…') в AST — CallExpression с MetaProperty (import + defer)
      const deferImport =
        ts.isMetaProperty(expression) &&
        expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
        expression.name.text === 'defer';
      const requireCall = ts.isIdentifier(expression) && expression.text === 'require';
      if (
        (dynamicImport || deferImport || requireCall) &&
        first !== undefined &&
        ts.isStringLiteralLike(first)
      ) {
        push(first);
      }
    } else if (ts.isImportTypeNode(node)) {
      // import('pkg').X в типовой позиции
      const { argument } = node;
      if (ts.isLiteralTypeNode(argument) && ts.isStringLiteralLike(argument.literal)) {
        push(argument.literal);
      }
    }
    ts.forEachChild(node, visit);
  }

  ts.forEachChild(source, visit);
  // Директивы всегда в прологе; сортировка восстанавливает порядок источника,
  // когда списки ссылок перемешаны между видами
  found.sort((a, b) => a.line - b.line);
  return found;
}
