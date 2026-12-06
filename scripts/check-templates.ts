/**
 * Checks every starter design without touching the database:
 *   pnpm templates:check
 * It reads TEMPLATES_DIR (default ./templates) and exits non-zero listing
 * every problem. Run it after editing a design.
 */
import 'dotenv/config';
import {
  defaultTemplatesDir,
  loadStarterTemplates,
  TemplateFolderError,
} from '../src/modules/templates/template-sync.js';

const dir = defaultTemplatesDir();
try {
  const templates = await loadStarterTemplates(dir);
  for (const { slug, manifest: m, assets, html } of templates) {
    const fields = m.schema.sections.reduce((n, s) => n + s.fields.length, 0);
    const kb = Math.round(Buffer.byteLength(html) / 1024);
    const thumb = assets.some((a) => a.name.startsWith('thumbnail.'));
    console.log(
      `✓ ${slug.padEnd(20)} ${m.category.padEnd(14)} ₹${(m.priceInPaise / 100).toLocaleString('en-IN')}  ${fields} fields, ${kb} kB, ${assets.length} assets${thumb ? '' : '  (no thumbnail)'}`,
    );
  }
  console.log(`
${templates.length} design(s) valid in ${dir}`);
} catch (error) {
  console.error(error instanceof TemplateFolderError ? error.message : error);
  process.exit(1);
}
