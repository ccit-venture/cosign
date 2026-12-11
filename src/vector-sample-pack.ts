/**
 * The reference vector pack — one artboard, one file per layer, drawing already
 * at its final position.
 *
 * Shared by the CLI seeder (`bun run seed:vector`) and the studio download
 * button, so the team never needs a terminal to get the files.
 */

const W = 400;
const H = 500;

const svg = (inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">${inner}</svg>`;

/**
 * 6 layers × 13 variants, all drawn on the same 400×500 artboard.
 * The coordinates are the final ones — no anchor math, no transforms.
 */
const PACK: Record<string, string> = {
  "01-background.svg": svg('<rect width="400" height="500" fill="#FDF3D7"/>'),
  "01-background.blue.svg": svg(
    '<rect width="400" height="500" fill="#CFE3FF"/>' +
      '<circle cx="200" cy="180" r="150" fill="#FFFFFF" opacity="0.5"/>'
  ),

  "02-legs.svg": svg(
    '<rect x="168" y="360" width="26" height="110" rx="12" fill="#1F2A44"/>' +
      '<rect x="206" y="360" width="26" height="110" rx="12" fill="#1F2A44"/>'
  ),
  "02-legs.orange.svg": svg(
    '<rect x="162" y="360" width="30" height="110" rx="12" fill="#E8A100"/>' +
      '<rect x="208" y="360" width="30" height="110" rx="12" fill="#E8A100"/>'
  ),

  "03-body.svg": svg(
    '<rect x="150" y="240" width="100" height="130" rx="26" fill="#2C3A5C"/>' +
      '<rect x="168" y="228" width="64" height="20" rx="10" fill="#2C3A5C"/>'
  ),

  "04-head.svg": svg(
    '<circle cx="200" cy="150" r="62" fill="#FFD9B3"/>' +
      '<circle cx="180" cy="142" r="7" fill="#1F2A44"/>' +
      '<circle cx="220" cy="142" r="7" fill="#1F2A44"/>' +
      '<path d="M182 172 q18 12 36 0" stroke="#1F2A44" stroke-width="5" fill="none" stroke-linecap="round"/>'
  ),
  "04-head.gold.svg": svg(
    '<circle cx="200" cy="150" r="62" fill="#E8A100"/>' +
      '<circle cx="180" cy="142" r="7" fill="#1F2A44"/>' +
      '<circle cx="220" cy="142" r="7" fill="#1F2A44"/>' +
      '<circle cx="182" cy="170" r="9" fill="#C98A00"/>' +
      '<circle cx="218" cy="170" r="9" fill="#C98A00"/>'
  ),
  "04-head.square.svg": svg(
    '<rect x="140" y="90" width="120" height="120" rx="34" fill="#3A4A70"/>' +
      '<rect x="172" y="140" width="18" height="10" rx="4" fill="#FFFFFF"/>' +
      '<rect x="210" y="140" width="18" height="10" rx="4" fill="#FFFFFF"/>'
  ),

  "05-hair.svg": svg(
    '<path d="M138 130 q20 -70 62 -70 q42 0 62 70 q-16 -34 -62 -34 q-46 0 -62 34z" fill="#1F2A44"/>'
  ),
  "05-hair.long.svg": svg(
    '<path d="M138 130 q20 -70 62 -70 q42 0 62 70 q4 40 -6 60 q-10 -40 -56 -40 q-46 0 -56 40 q-10 -20 -6 -60z" fill="#1F2A44"/>'
  ),
  "05-hair.gold.svg": svg(
    '<path d="M138 130 q20 -70 62 -70 q42 0 62 70 q-16 -34 -62 -34 q-46 0 -62 34z" fill="#C98A00"/>'
  ),

  "06-glasses.svg": svg('<g/>'),
  "06-glasses.round.svg": svg(
    '<circle cx="180" cy="142" r="17" fill="none" stroke="#1F2A44" stroke-width="3"/>' +
      '<circle cx="220" cy="142" r="17" fill="none" stroke="#1F2A44" stroke-width="3"/>' +
      '<path d="M197 142 h6" stroke="#1F2A44" stroke-width="3"/>'
  ),
};


export const PACK_WIDTH = W;
export const PACK_HEIGHT = H;
export { PACK };
