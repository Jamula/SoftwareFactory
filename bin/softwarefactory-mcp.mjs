#!/usr/bin/env node
import { runMcpCli } from '../tools/engineering-factory/mcp-agent-connector.mjs';

process.exitCode = await runMcpCli();
