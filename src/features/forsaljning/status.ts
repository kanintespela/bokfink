import type { Forsaljningsstatus } from '../../domain/faktura/status';

export const STATUSNAMN: Record<Forsaljningsstatus, string> = {
  obetald: 'Obetald',
  betald: 'Betald',
  krediterad: 'Krediterad',
  att_aterbetala: 'Att betala tillbaka',
  aterbetald: 'Återbetald',
  att_bokfora: 'Att bokföra',
  klar: 'Klar',
};
