#!/usr/bin/env node
import { runCli } from '../lib/cli.mjs';

const code = await runCli(process.argv.slice(2));
if (code !== 0) process.exitCode = code;
