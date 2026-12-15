import { EventEmitter } from 'node:events';

export type SourceKind = 'serial' | 'replay' | 'synthetic';

export interface SourceInfo {
  kind: SourceKind;
  connected: boolean;
  accepts_commands: boolean;
  [k: string]: unknown;
}

/**
 * A line source. Events:
 *  'line' (raw: string)           one raw line, without the newline
 *  'state' (connected, detail?)   connection state changes
 */
export abstract class Source extends EventEmitter {
  abstract readonly kind: SourceKind;
  abstract start(): void | Promise<void>;
  abstract stop(): Promise<void>;
  /** Send one command character to the device. Resolves false if it could not be sent. */
  abstract write(cmd: string): Promise<boolean>;
  abstract info(): SourceInfo;
}
