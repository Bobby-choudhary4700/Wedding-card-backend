/**
 * Validates every template manifest without touching the database:
 *   pnpm templates:check
 * It reads TEMPLATES_DIR (default ../Wedding-Card/src/templates) and exits
 * non-zero listing every problem. Run it after editing a manifest.
 */
import 'dotenv/config';
import {
  defaultTemplatesDir,
  loadManifests,
  ManifestError,
} from '../src/modules/templates/template-sync.js';

const dir = defaultTemplatesDir();
try {
  const templates = await loadManifests(dir);
  for (const { manifest: m, thumbnailFile } of templates) {
    const fields = m.schema.sections.reduce((n, s) => n + s.fields.length, 0);
    console.log(
      `✓ ${m.componentKey.padEnd(20)} ${m.category.padEnd(14)} ₹${(m.priceInPaise / 100).toLocaleString('en-IN')}  ${fields} fields${thumbnailFile ? '' : '  (no thumbnail)'}`,
    );
  }
  console.log(`\n${templates.length} template(s) valid in ${dir}`);
} catch (error) {
  console.error(error instanceof ManifestError ? error.message : error);
  process.exit(1);
}
