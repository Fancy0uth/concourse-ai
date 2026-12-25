"""Exercise the authored OpenGL meshes with real audio-to-expression weights."""
import argparse
import hashlib
import json
import os
import sys
from pathlib import Path
from time import perf_counter

import cv2
import numpy as np
import soundfile as sf

project = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(project / 'media'))
from rig import LamPose, Portrait, RATE
from wardrobe import GUIDES

ap = argparse.ArgumentParser()
ap.add_argument('--thumbnails',action='store_true',help='Write locally rendered previews to public/')
args = ap.parse_args()
runtime = Path(os.environ.get('LIVEX_RUNTIME') or (project / '.livex-runtime').read_text('utf-8-sig').strip())
images = Path(os.environ.get('LIVEX_EVIDENCE',runtime / 'guide-probe'))
images.mkdir(exist_ok=True,parents=True)
pcmfile = Path(os.environ.get('LIVEX_TEST_VOICE','')) / "manual.wav"
if pcmfile.is_file():
    pcm, rate = sf.read(pcmfile,dtype='float32')
    assert rate==RATE and pcm.ndim==1
else:
    from speech import Speech
    pcm = Speech(runtime/'models').synthesize('欢迎来到云港服务中心，今天有什么需要？','zh')
poses=LamPose(runtime/'models')(pcm)
mouth=poses[np.argmax(poses[:,24])]
renderer=Portrait()
results=[]
unique=set()
for key,g in GUIDES.items():
    still=renderer.draw(15,None,key)
    again=renderer.draw(15,None,key)
    assert np.array_equal(still,again)
    spoken=renderer.draw(15,mouth,key)
    dark=renderer.draw(15,None,key,True)
    assert not dark[0:60,0:55].any()
    assert still.shape==(620,480,3)
    pixels=int((np.max(cv2.absdiff(spoken,still),axis=-1)>12).sum())
    assert pixels>1500, (key,pixels)
    path=project/'public'/('lx-guide-'+key+'.webp')
    if args.thumbnails:
        assert cv2.imwrite(str(path),still,[cv2.IMWRITE_WEBP_QUALITY,92])
    thumb=cv2.imread(str(path))
    assert thumb is not None and thumb.shape==still.shape
    assert np.mean(cv2.absdiff(still,thumb))<5
    digest=hashlib.sha256(still.tobytes()).hexdigest()
    unique.add(digest)
    begin=perf_counter()
    for i in range(60):
        renderer.draw(i,poses[i%len(poses)],key,i%2==0)
    results.append(dict(id=key,name=g['name'],pixels=pixels,hash=digest,
                        fps=round(60/(perf_counter()-begin),1)))
    print(key,pixels,results[-1]['fps'],flush=True)
assert len(results)==len(unique)==12
(images/'guides.json').write_text(json.dumps(results,ensure_ascii=False,indent=2),'utf8')
print('12 guides, unvoiced/voiced, silhouette, black + studio background, 720 timed GL frames passed.')
