/**
 * Put scene data into the player template as an inline JSON script, so the
 * output is one file that runs offline. "<" is escaped so no value can close
 * the script tag early.
 */
export function inlineData(template, scenes) {
  if (!template.includes('<!--DATA-->')) throw new Error('Player template is missing the <!--DATA--> marker');
  const json = JSON.stringify(scenes).replace(/</g, '\\u003c');
  return template.replace('<!--DATA-->', () => `<script id="routes" type="application/json">${json}</script>`);
}
