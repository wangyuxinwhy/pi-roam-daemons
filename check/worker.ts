// Standalone Node entry, not a Pi facet. No tsconfig, language service plugins, package imports or emit.
import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { compileSource, hostNames, sdk } from "../compiler.ts";
import type { Dependencies, Diagnostic } from "../contract.ts";
import { declaredPackage, packageURL } from "../dependencies/resolve.ts";

type Input = { source: string; dependencies: Dependencies; root?: string; worker: string };
const plugin = process.cwd();
const main = join(plugin, "main.mts");
const scope = join(plugin, "scope.ts");
const builtins = new Set<string>(hostNames);
const options: ts.CompilerOptions = {
	strict: true,
	noEmit: true,
	skipLibCheck: true,
	erasableSyntaxOnly: true,
	verbatimModuleSyntax: true,
	allowImportingTsExtensions: true,
	target: ts.ScriptTarget.ES2024,
	module: ts.ModuleKind.NodeNext,
	moduleResolution: ts.ModuleResolutionKind.NodeNext,
	types: ["node"],
	typeRoots: [join(plugin, "node_modules/@types")],
};

function build({ source, worker, root, dependencies }: Input) {
	const host = ts.createCompilerHost(options, true);
	const read = host.readFile;
	host.readFile = (name) => (name === main ? source : read(name));
	const cache = ts.createModuleResolutionCache(plugin, host.getCanonicalFileName, options);
	// Resolve SDK types relative to Pi itself, even for a Git install with no SDK in the plugin's node_modules.
	// The virtual file cannot reach the plugin's dependencies or walk up to an ancestor's node_modules.
	host.resolveModuleNameLiterals = (literals, from, _redirect, _opts, file) =>
		literals.map((literal) => {
			const name = literal.text;
			let anchor = from;
			if (name === sdk || /^@earendil-works\/pi-roam\/v1\/(?:[a-z-]+\/)?[a-z-]+$/.test(name)) anchor = worker;
			else if (from === main) {
				// Older published examples explicitly import the same type from ../scope.ts.
				// Resolve just that specifier, never a user-supplied relative path on disk.
				if (name === "pi-roam-daemons/scope" || name === "../scope.ts")
					return { resolvedModule: { resolvedFileName: scope, extension: ts.Extension.Ts } };
				if (!root || !declaredPackage(name, dependencies)) return { resolvedModule: undefined };
				anchor = join(root, "entry.mjs");
			}
			const mode =
				from === main || anchor === worker
					? ts.ModuleKind.ESNext
					: ts.getModeForUsageLocation(file, literal, options);
			const resolved = ts.resolveModuleName(name, anchor, options, host, cache, undefined, mode);
			if (
				from === main &&
				anchor !== worker &&
				resolved.resolvedModule &&
				!resolved.resolvedModule.resolvedFileName.startsWith(join(root!, "node_modules") + sep)
			)
				return { resolvedModule: undefined };
			return resolved;
		});
	const program = ts.createProgram([main, scope], options, host);
	const file = program.getSourceFile(main)!;
	return { program, file };
}

function check(input: Input): Diagnostic[] {
	const { source, dependencies, root } = input;
	const diagnostics: Diagnostic[] = [];
	const parsed = ts.createSourceFile(main, source, ts.ScriptTarget.ES2024, false);
	if (
		parsed.referencedFiles.length ||
		parsed.typeReferenceDirectives.length ||
		parsed.libReferenceDirectives.length ||
		parsed.hasNoDefaultLib
	)
		return [{ severity: "error", code: "DAEMON006", message: "Use imports instead of triple-slash references." }];
	const { file, program } = build(input);
	function add(
		code: string,
		message: string,
		start?: number,
		length?: number,
		severity: Diagnostic["severity"] = "error",
	) {
		const at = start === undefined ? undefined : file.getLineAndCharacterOfPosition(start);
		diagnostics.push({
			code,
			severity,
			message: message.slice(0, 1200),
			...(at ? { line: at.line + 1, column: at.character + 1, length: length ?? 0 } : {}),
		});
	}
	function report(d: ts.Diagnostic) {
		let text = ts.flattenDiagnosticMessageText(d.messageText, "\n");
		// A missing .d.ts often includes absolute installation paths in TS7016.
		if (root) text = text.replaceAll(root, "<dependencies>");
		text = text.replaceAll(plugin, "<daemon>");
		add(
			`TS${d.code}`,
			text,
			d.start,
			d.length,
			d.category === ts.DiagnosticCategory.Error
				? "error"
				: d.category === ts.DiagnosticCategory.Warning
					? "warning"
					: "info",
		);
	}
	const syntax = program.getSyntacticDiagnostics(file);
	if (syntax.length) {
		syntax.forEach(report);
		return diagnostics;
	}
	const checker = program.getTypeChecker();
	const scopeFile = program.getSourceFile(scope)!;
	const factory = scopeFile.statements.find((s) => ts.isTypeAliasDeclaration(s) && s.name.text === "Factory");
	if (!factory || !ts.isTypeAliasDeclaration(factory) || program.getSemanticDiagnostics(scopeFile).length)
		throw new Error("Unavailable factory declarations");
	const contract = checker.getTypeFromTypeNode(factory.type);
	const module = checker.getSymbolAtLocation(file);
	const exported = module && checker.getExportsOfModule(module).find((s) => s.name === "default");
	if (!exported) add("DAEMON001", "Expected a default factory export.");
	else {
		const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
		const decl =
			symbol.valueDeclaration?.getSourceFile() === file
				? symbol.valueDeclaration
				: (exported.declarations?.[0] ?? file);
		let value: ts.Node =
			ts.isVariableDeclaration(decl) && decl.initializer
				? decl.initializer
				: ts.isExportAssignment(decl)
					? decl.expression
					: decl;
		// A void callback annotation can conceal a promise-returning initializer.
		while (ts.isParenthesizedExpression(value) || ts.isAsExpression(value) || ts.isSatisfiesExpression(value))
			value = value.expression;
		const type = checker.getTypeAtLocation(value);
		const sig = type.getCallSignatures()[0];
		if (!sig || !checker.isTypeAssignableTo(type, contract))
			add("DAEMON002", "Default export must be a synchronous Daemon Factory.", value.getStart(), value.getWidth());
		else if (!(sig.getReturnType().flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined | ts.TypeFlags.Never)))
			add(
				"DAEMON002",
				"The factory must be synchronous and return nothing. Put async work in self.onLive.",
				value.getStart(),
				value.getWidth(),
			);
	}
	function visit(node: ts.Node, top: boolean) {
		if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
			add("DAEMON003", "Dynamic imports are not supported.", node.getStart(), node.getWidth());
		if (top && (ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier)))
			add("DAEMON003", "Top-level await is not supported.", node.getStart(), node.getWidth());
		ts.forEachChild(node, (child) => visit(child, top && !ts.isFunctionLike(node)));
	}
	visit(file, true);
	if (!diagnostics.some((d) => d.code === "DAEMON001" || d.code === "DAEMON003")) {
		try {
			const { imports } = compileSource(source, "main.ts");
			const locations = new Map<string, ts.Node>();
			for (const s of file.statements)
				if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier))
					locations.set(s.moduleSpecifier.text, s.moduleSpecifier);
			for (const { name } of imports) {
				if (builtins.has(name) || (name.startsWith("node:") && isBuiltin(name))) continue;
				try {
					if (!root) throw new Error();
					packageURL(name, dependencies, root, (spec) =>
						import.meta.resolve(spec, pathToFileURL(join(root, "entry.mjs")).href),
					);
				} catch {
					const node = locations.get(name);
					add(
						"DAEMON004",
						`Unsupported or unresolved runtime import: ${name}`,
						node?.getStart(),
						node?.getWidth(),
					);
				}
			}
		} catch (error) {
			add("DAEMON003", error instanceof Error ? error.message : "Unsupported runtime syntax.");
		}
	}
	program.getGlobalDiagnostics().forEach(report);
	program.getSemanticDiagnostics(file).forEach(report);
	return diagnostics;
}
const input: Input = JSON.parse(readFileSync(0, "utf8"));
const results = check(input);
if (results.length > 64)
	results.splice(63, results.length - 63, {
		code: "DAEMON007",
		severity: "error",
		message: "Too many diagnostics. Showing the first 63.",
	});
process.stdout.write(JSON.stringify(results));
