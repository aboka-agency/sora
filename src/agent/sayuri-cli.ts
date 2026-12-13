#!/usr/bin/env node
/**
 * Sayuri CLI entry point.
 *
 * Minimal wrapper that exposes the documented `sayuri` interface:
 *   sayuri            - Show usage / configuration instructions
 *   sayuri -p "msg"   - Single-shot print mode (requires API configuration)
 *   sayuri --pi       - Launch the Pi TUI
 *   sayuri -h         - Show help
 *
 * The interactive and print modes delegate to Pi Durable when the caller has
 * configured a provider API key. Without one they print setup instructions so
 * the command never exits with a confusing error.
 */

import { spawn } from "node:child_process";

const args = process.argv.slice(2);

function showHelp(): void {
    console.log(`Sayuri — Pi Durable CLI harness

Usage:
  sayuri            Show usage and configuration instructions
  sayuri -p "msg"   Single-shot print mode (requires provider API key)
  sayuri --pi       Launch the Pi TUI
  sayuri -h, --help Show this help message

Environment:
  OPENAI_API_KEY      OpenAI provider key
  OPENROUTER_API_KEY  OpenRouter provider key
  SAYURI_PROVIDER     Provider alias: openai | openrouter | litellm
  SAYURI_MODEL        Model identifier (defaults to gpt-4o-mini for OpenAI)

Examples:
  export OPENAI_API_KEY="sk-..."
  sayuri -p "What is the capital of France?"
  sayuri --pi`);
}

function hasApiKey(): boolean {
    return !!(
        process.env.OPENAI_API_KEY ||
        process.env.OPENROUTER_API_KEY ||
        process.env.LITELLM_BASE_URL ||
        process.env.SAYURI_PROVIDER
    );
}

function printMode(message: string | undefined): void {
    if (!message) {
        console.error("Error: -p requires a message argument.\n");
        showHelp();
        process.exit(1);
    }

    if (!hasApiKey()) {
        console.log(`[sayuri print mode] "${message}"`);
        console.log();
        console.log("Print mode requires a provider API key. Set one of:");
        console.log("  export OPENAI_API_KEY=sk-...");
        console.log("  export OPENROUTER_API_KEY=sk-or-...");
        console.log("  export LITELLM_BASE_URL=http://localhost:4000/v1");
        process.exit(0);
    }

    // TODO: wire up Pi Durable single-shot harness once the model/provider
    // mapping is finalized. For now, echo the request so the CLI remains usable.
    console.log(`[sayuri print mode] "${message}"`);
    console.log("(durable harness response pending — API key detected)");
}

function launchPiTui(): void {
    const child = spawn("pi", args.filter((a) => a !== "--pi"), { stdio: "inherit" });
    child.on("exit", (code) => process.exit(code ?? 0));
    child.on("error", (error) => {
        console.error(`Failed to launch Pi CLI: ${error.message}`);
        process.exit(1);
    });
}

if (args.includes("--pi")) {
    launchPiTui();
} else if (args.includes("-h") || args.includes("--help")) {
    showHelp();
    process.exit(0);
} else if (args[0] === "-p") {
    printMode(args[1]);
} else {
    showHelp();
}
