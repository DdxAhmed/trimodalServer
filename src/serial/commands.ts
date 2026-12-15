import type { Logger } from 'pino';
import type { Pipeline } from '../processing/pipeline';
import type { Source } from '../sources/base';
import type { Cmd } from '../types';

export interface CommandOrigin {
  via: 'api' | 'tcp' | 'heartbeat';
  by?: string;
}

export interface CommandResult {
  ok: boolean;
  error?: string;
  /** suggested HTTP status when !ok */
  status?: 409 | 503;
}

/** The single path to the ESP32. Everything except heartbeats is logged as a 'command' event. */
export class CommandService {
  constructor(
    private readonly source: Source,
    private readonly pipeline: Pipeline,
    private readonly log: Logger,
    /** false for firmware that understands no stop/reset/heartbeat (aug4a) */
    private readonly commandsSupported = true,
  ) {}

  async send(cmd: Cmd, origin: CommandOrigin): Promise<CommandResult> {
    const info = this.source.info();
    let ok = false;
    let error: string | undefined;
    let status: 409 | 503 = 503;
    if (!this.commandsSupported) {
      error = 'not_supported_by_firmware';
      status = 409;
    } else if (!info.accepts_commands) {
      error = `source '${info.kind}' does not accept commands`;
      status = 409;
    } else if (!info.connected) error = 'source not connected';
    else {
      ok = await this.source.write(cmd);
      if (!ok) error = 'write failed';
    }
    if (origin.via !== 'heartbeat') {
      const by = origin.by ?? origin.via;
      this.pipeline.addEvent({
        type: 'command',
        severity: cmd === 'S' ? 'warning' : 'info',
        message: ok
          ? `Command '${cmd}' (${cmd === 'S' ? 'stop motor' : cmd === 'R' ? 'reset latch' : 'heartbeat'}) sent by ${by} via ${origin.via}`
          : `Command '${cmd}' by ${by} via ${origin.via} FAILED: ${error}`,
        data: { cmd, by, via: origin.via, ok, error: error ?? null },
      });
    }
    return ok ? { ok } : { ok, error, status };
  }

  /** Fire-and-forget heartbeat every second; stops with the returned function. */
  startHeartbeat(): () => void {
    if (!this.commandsSupported) return () => undefined;
    const t = setInterval(() => {
      void this.send('H', { via: 'heartbeat' }).catch((err) => this.log.debug({ err }, 'heartbeat failed'));
    }, 1000);
    t.unref();
    return () => clearInterval(t);
  }
}
