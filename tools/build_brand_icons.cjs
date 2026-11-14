// Resize the ImageGen master into web/install assets; keeps all clients on one mark.
// macOS: node tools/build_brand_icons.cjs (sips is built in).
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const master = path.join(root, 'docs/brand/atrium-icon-master.png');
const outputs = {
  'img/atrium-logo.png': 512,
  'icons/pwa-192.png': 192, 'icons/pwa-512.png': 512,
  'icons/maskable-192.png': 192, 'icons/maskable-512.png': 512,
  'icons/apple-touch-icon.png': 180, 'icons/favicon-32.png': 32,
};
for (const [file, size] of Object.entries(outputs)) {
  execFileSync('sips', ['--resampleHeightWidth', String(size), String(size), master, '--out', path.join(root, 'frontend', file)], { stdio: 'ignore' });
}
// Self-contained SVG aliases support existing bookmarks and cached shell references.
// These wrap raster artwork; the image is not misrepresented as vector source.
for (const [file, png] of Object.entries({ 'img/logo.svg': 'img/atrium-logo.png', 'icons/app-icon.svg': 'icons/pwa-512.png', 'icons/maskable-icon.svg': 'icons/maskable-512.png', 'favicon.svg': 'icons/favicon-32.png' })) {
  const data = fs.readFileSync(path.join(root, 'frontend', png)).toString('base64');
  fs.writeFileSync(path.join(root, 'frontend', file), `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 512 512" role="img" aria-label="Atrium"><image width="512" height="512" xlink:href="data:image/png;base64,${data}"/></svg>\n`);
}
// ICO supports embedded PNG; retain a legacy favicon URL for older bookmarks.
const png = fs.readFileSync(path.join(root, 'frontend/icons/favicon-32.png'));
const header = Buffer.alloc(22);
header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4);
header[6] = 32; header[7] = 32;
header.writeUInt16LE(1, 10); header.writeUInt16LE(32, 12);
header.writeUInt32LE(png.length, 14); header.writeUInt32LE(22, 18);
fs.writeFileSync(path.join(root, 'frontend/favicon.ico'), Buffer.concat([header, png]));
console.log('Built Atrium logo, favicon, Apple and PWA icons.');
