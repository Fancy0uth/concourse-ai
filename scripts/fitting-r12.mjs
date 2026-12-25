// Test-only module graph. Verify the previous code before importing it into
// the browser probe. A changed relative dependency must never resolve to
// the current implementation. Bare imports use the app's locked libraries.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { normalizePath } from 'vite';
import { project } from './runtime.mjs';

const hashes = {
  'components/three/Jersey.tsx': '5155fd6fb78cddedb4764eace65f4aef40599580f789a1b9eb6a76c9cff061ae',
  'components/three/Outerwear.tsx': 'd2cd793322017f2a17050348e869c5cc6b7a1fb610c005424bd907fa52d3bf3b',
  'components/three/Runner.tsx': '6efc113d201022ec1b7eb5fb8669ae89f8e402453e28b6ad9b0a9a711be451ee',
  'components/three/Stage.tsx': 'ce430a7465b104918ec5eb23cbde6b2df183b2718d351d9b845f5a5b533ff2eb',
  'components/three/coat.ts': '6d788749c422cedf796d0747789e4a2a1ef7019d2537eef6f10b21cb604e987c',
  'components/three/fabric.ts': '827f776c3a259caa0d5c24687c88ed4375529014f88b77fdb5734a757a970844',
  'components/three/overlay.ts': 'a39fe2e7714d10964f642090705d146f59500b27afe792aeb1db991225964092',
  'components/three/tailoring.ts': 'fd8898f79563cec062aba3e19e2cb03f7b1c07949d5ef7131656ec2cdad54b55',
  'lib/garmentLining.ts': '3d312cde38e996d59fda2c7d88ed03e3ba7cf5572cfda4099b0820073a566f1d',
  'lib/occlusion.ts': 'acc53b5da0dcaf1d8c8d8faa4a4649e263332c92862880f708d95c162b5e3eee',
  'lib/outerwear.ts': '38b62273f1c92ac230e932874c59577e2b89937b13e33e8ae7685bdc010439cc',
  'lib/sceneFit.ts': '4e63d355c64ba1b580f05dc7f3f2ba748f18b0eafbedc25fa8db57eb2e07f23f',
  'lib/uniform.ts': '7fcc8ee6df2138fa1fbba2e051e549fc145beaa5dafa18ca1fea37983ef17a63',
  'lib/variantScale.ts': '77b04ddc05c888e382dc9183c190f0ed26777e467b5e280893693d54169788e6'
};

export async function fittingR12(root) {
  const prefix = normalizePath(join(project, 'src', 'prior-r12')) + '/';
  const modules = new Map();
  for (const [file, expected] of Object.entries(hashes)) {
    const bytes = await readFile(join(root, 'src', file));
    if (createHash('sha256').update(bytes).digest('hex') !== expected)
      throw Error('Unexpected R12 module ' + file);
    modules.set(prefix + file, bytes.toString('utf8'));
  }
  const probe = normalizePath(join(project, 'scripts/fitting-probe.ts'));
  return [{
    name: 'livex-fit-r12',
    enforce: 'pre',
    resolveId(id, importer) {
      const entry = id.startsWith('r12-fit/');
      if (!entry && (!id.startsWith('.') || !importer?.startsWith(prefix))) return;
      const path = entry ? prefix + id.slice(8) : posix.join(posix.dirname(importer), id);
      for (const ext of ['', '.ts', '.tsx']) if (modules.has(path + ext)) return path + ext;
      throw Error('Unverified R12 import ' + id);
    },
    load(id) { return modules.get(id); },
    transform(source, id) {
      if (normalizePath(id) !== probe) return;
      return {
        code: `import { jerseyLayer as r12Jersey } from 'r12-fit/components/three/Jersey';
          import { coatLayer as r12Coat } from 'r12-fit/components/three/Outerwear';
          import { footLayer as r12Shoes } from 'r12-fit/components/three/Runner';
          import { createOcclusion as r12Occlusion } from 'r12-fit/lib/occlusion';
          (window as any).previousFitting = { jersey: r12Jersey, coat: r12Coat, shoes: r12Shoes, occlusion: r12Occlusion };
        ` + source,
        map: null,
      };
    },
  }];
}
