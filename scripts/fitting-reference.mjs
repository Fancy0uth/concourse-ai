import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { normalizePath } from 'vite';
import { project } from './runtime.mjs';

// Only used by the opt-in A/B test. No prior source, photographs or model
// parameters are bundled into the application. Verify all imported files.
const reference = {
  'lib/uniform.ts': '5E9AB7C3F14577369AF0411404BF26E16C3EE3D5182726DA658C8F6373C780CC',
  'components/three/Runner.tsx': '73D7620651075F004B8E0371DBAAEC137CC5396BB6109B05FC5473C2B365B586',
  'components/three/coat.ts': 'ACEB34E5EFB5711E3F3B96DF7B5CC19F74876A8352B0F9A2F24C7D4925147599',
  'components/three/Outerwear.tsx': '5BE90D27095DBC347CE5702BE0C6A21CD300711EC3AB7D543433138707F4EBD1',
  'components/three/overlay.ts': 'CD952EC049AEE22A2EE5A670C1DA60D57AC00437A9048A43631751C8C0C6D779',
  'lib/fit.ts': '7281AB9400EC55BF4EF7FE6CB58218385CAD9B17B97487707097A62002E6EF80',
};
export async function priorFitting(root) {
  if (!root) return [];
  const files = new Map();
  for (const [file, digest] of Object.entries(reference)) {
    const source = await readFile(join(root, 'src', file));
    if (createHash('sha256').update(source).digest('hex').toUpperCase() !== digest)
      throw Error('Unknown baseline: ' + file);
    const name = 'lx-fit-24/' + file;
    let text = source.toString('utf8');
    // Relative imports of the two changed submodules need the same pinned
    // implementation. React, Three and unchanged Stage are shared.
    for (const item of ['coat', 'overlay'])
      text = text.replace("from './" + item + "'", "from 'lx-fit-24/components/three/" + item + ".ts'");
    text = text.replace("from '../../lib/uniform'", "from 'lx-fit-24/lib/uniform.ts'");
    files.set(name, {
      source: text,
      id: normalizePath(join(project, 'src', file.replace(/([^/]+)$/, 'prior-$1'))),
    });
  }
  const probe = normalizePath(join(project, 'scripts/fitting-probe.ts'));
  return [
    {
      name: 'livex-offline-fitting-reference',
      enforce: 'pre',
      resolveId(id) {
        return files.get(id)?.id;
      },
      load(id) {
        for (const value of files.values()) if (value.id === id) return value.source;
      },
      transform(code, id) {
        if (normalizePath(id) !== probe) return;
        return {
          code:
            `import { coatLayer as priorCoat } from "lx-fit-24/components/three/Outerwear.tsx";
    import { footLayer as priorShoes } from "lx-fit-24/components/three/Runner.tsx";
    import { estimate as priorFit,drawFit as priorFrame } from "lx-fit-24/lib/fit.ts";
    import { drawUniform as priorUniform,uniformPlacement as priorPlacement } from "lx-fit-24/lib/uniform.ts";
    (window as any).previousFitting={uniform:priorUniform,place:priorPlacement,coat:priorCoat,shoes:priorShoes,estimate:priorFit,frame:priorFrame};
    ` + code,
          map: null,
        };
      },
    },
  ];
}
