import type { RequestHandler } from 'express';
import type { SandboxRunner } from '../src/sandbox-runner.js';
export function consoleApi(root: string, runner: SandboxRunner): RequestHandler;
