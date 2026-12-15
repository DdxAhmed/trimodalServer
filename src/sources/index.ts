import type { Logger } from 'pino';
import type { Config } from '../config';
import { SerialSource } from '../serial/serialSource';
import type { Source } from './base';
import { ReplaySource } from './replay';
import { SyntheticSource } from './synthetic';

export function createSource(cfg: Config, log: Logger): Source {
  switch (cfg.source) {
    case 'serial':
      return new SerialSource(cfg.serialPort, cfg.baud, log.child({ src: 'serial' }), cfg.profile === 'aug4a');
    case 'replay':
      return new ReplaySource(cfg.replayFile!, log.child({ src: 'replay' }), cfg.profile);
    default:
      return new SyntheticSource(log.child({ src: 'synthetic' }), cfg.profile);
  }
}
export type { Source } from './base';
export { SyntheticSource } from './synthetic';
