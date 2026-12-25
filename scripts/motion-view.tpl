<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'none'; img-src 'self' file: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
    />
    <title>试穿动作回放 · LiveX 本地验收</title>
    <style>
      :root {
        --fg: #f3f9f8;
        --sub: #a9c1c7;
        --night: #0c202b;
        --well: #102b38;
        --line: #294758;
        --mint: #75ead2;
        --head: 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif;
        --mono: 'Cascadia Mono', Consolas, monospace;
      }
      * {
        box-sizing: border-box;
      }
      body {
        margin: 0;
        background: var(--night);
        color: var(--fg);
        font: 15px/1.55 var(--head);
        text-rendering: optimizeLegibility;
      }
      button,
      select {
        appearance: none;
        color: inherit;
        background: transparent;
        font: inherit;
        font-size: 14px;
        line-height: 1.4;
        border: 1px solid transparent;
        border-radius: 7px;
        min-height: 39px;
        padding: 8px 15px;
        cursor: pointer;
      }
      button,
      select,
      input,
      a {
        touch-action: manipulation;
      }
      button:hover:not(:disabled),
      select:hover {
        background: #284555;
      }
      button:focus-visible,
      select:focus-visible,
      input:focus-visible,
      a:focus-visible {
        outline: 3px solid #ffdc88;
        outline-offset: 3px;
      }
      button:disabled {
        opacity: 0.38;
        cursor: default;
      }
      button:active:not(:disabled) {
        transform: translateY(1px);
      }
      button[aria-pressed='true'],
      button[aria-pressed='true']:hover {
        color: var(--night);
        background: var(--mint);
        font-weight: 700;
      }
      select {
        border-color: #456371;
        padding-right: 32px;
        line-height: 1.5;
        min-height: 41px;
      }
      select option {
        color: #eff8f7;
        background: var(--night);
      }
      a {
        color: var(--mint);
        text-underline-offset: 4px;
        text-decoration-thickness: 1px;
      }
      a:hover {
        text-decoration: underline;
      }
      nav,
      main,
      footer {
        width: min(1152px, calc(100% - 72px));
        margin: auto;
      }
      nav,
      .brand,
      .links,
      .tools,
      .bar,
      .control,
      .steps,
      .caption,
      .group,
      .chapter,
      .by {
        display: flex;
        align-items: center;
      }
      nav {
        padding: 16px 0 14px;
        border-bottom: 1px solid var(--line);
        justify-content: space-between;
      }
      .brand {
        gap: 13px;
        color: var(--mint);
        font: 600 13px var(--mono);
        letter-spacing: 0.5px;
      }
      .brand strong {
        font: 600 20px/1 var(--head);
        letter-spacing: -0.6px;
        color: white;
      }
      .brand svg {
        width: 27px;
        height: 27px;
      }
      .links {
        gap: 22px;
      }
      .links a {
        font-size: 14px;
        text-decoration: none;
      }
      .links a:hover {
        text-decoration: underline;
      }
      .by {
        align-items: flex-end;
        justify-content: space-between;
        gap: 18px;
        padding: 24px 0 20px;
      }
      h1,
      h2,
      p {
        margin: 0;
      }
      h1 {
        font-size: clamp(26px, 2.5vw, 36px);
        line-height: 1.2;
        letter-spacing: -1px;
      }
      .by p {
        font-size: 14px;
        margin: 9px 0 0;
        color: var(--sub);
      }
      .tools {
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        padding-bottom: 14px;
      }
      .tools .group {
        gap: 4px;
      }
      .group .initial {
        border-color: #43707a;
      }
      .group {
        flex-shrink: 0;
        gap: 3px;
        background: #142f3c;
        border: 1px solid #2b4b59;
        border-radius: 10px;
        padding: 3px;
      }
      .group button {
        min-width: 76px;
      }
      .group svg,
      .control svg,
      .tools button svg {
        height: 17px;
        width: 17px;
        vertical-align: -3px;
        margin-right: 7px;
        stroke: currentColor;
        stroke-width: 1.7;
        fill: none;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .side {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .label {
        white-space: nowrap;
        position: relative;
        display: inline-flex;
        align-items: center;
        gap: 9px;
        font-size: 14px;
        color: var(--sub);
      }
      .label select {
        color: var(--fg);
      }
      .label:after {
        content: '';
        position: absolute;
        right: 13px;
        width: 6px;
        height: 6px;
        top: calc(50% - 5px);
        border: solid currentColor;
        border-width: 0 1.5px 1.5px 0;
        transform: rotate(45deg);
        pointer-events: none;
      }
      .viewport {
        border: 1px solid #3c5360;
        overflow: hidden;
        border-radius: 12px;
        background: #07151f;
      }
      .stage {
        display: grid;
        grid-template-columns: 1fr 1fr;
        position: relative;
        background: #0b1d28;
        gap: 2px;
        --divider: 50%;
        --cut: 50%;
      }
      .view {
        margin: 0;
        min-width: 0;
        position: relative;
        isolation: isolate;
        background: #182e39;
      }
      canvas {
        width: 100%;
        display: block;
        object-fit: contain;
        height: clamp(335px, 49vh, 548px);
        color: var(--fg);
      }
      .stage.full canvas {
        height: clamp(408px, 61vh, 650px);
      }
      .caption {
        position: absolute;
        inset: 13px 12px auto;
        justify-content: space-between;
        pointer-events: none;
        gap: 6px;
        flex-wrap: wrap;
      }
      .cap,
      .badge {
        display: inline-block;
        border-radius: 5px;
        font-size: 13px;
        padding: 5px 10px;
        background: rgba(5, 20, 27, 0.88);
        color: var(--fg);
        font-weight: 600;
      }
      .badge {
        font-weight: 500;
        background: #10212aeb;
        color: #ffe8a0;
      }
      .cap.latest {
        background: #033b39f0;
        color: #b1ffec;
      }
      .after .caption {
        flex-direction: row-reverse;
      }
      [hidden] {
        display: none !important;
      }
      #curtain {
        display: none;
      }
      .wipe .view {
        grid-area: 1/1;
      }
      .wipe {
        grid-template-columns: 1fr;
      }
      .wipe .before {
        z-index: 2;
        background: transparent;
      }
      .wipe .after {
        z-index: 1;
      }
      .wipe .before canvas {
        background: #182e39;
        clip-path: inset(0 var(--cut) 0 0);
      }
      .wipe .badge {
        position: absolute;
        left: 0;
        top: 37px;
      }
      .wipe .after .badge {
        left: auto;
        right: 0;
      }
      .wipe #curtain {
        display: block;
        position: absolute;
        inset: 0;
        z-index: 4;
      }
      #curtain input {
        appearance: none;
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        opacity: 0.001;
        margin: 0;
        cursor: ew-resize;
        touch-action: none;
      }
      #curtain input::-webkit-slider-thumb {
        appearance: none;
        width: 1px;
        height: 1px;
      }
      #curtain input::-moz-range-thumb {
        width: 1px;
        height: 1px;
      }
      #curtain:focus-within .divider {
        background: #ffde88;
      }
      .divider {
        height: 100%;
        width: 2px;
        position: absolute;
        left: var(--divider);
        top: 0;
        transform: translateX(-50%);
        background: white;
        box-shadow: 0 0 4px #10283280;
        pointer-events: none;
      }
      .divider > span {
        display: grid;
        place-items: center;
        position: absolute;
        top: 83%;
        left: 1px;
        transform: translate(-50%, -50%);
        width: 37px;
        height: 37px;
        color: var(--night);
        border: 1px solid #16374220;
        background: white;
        box-shadow: 0 3px 11px #00141c35;
        border-radius: 50%;
      }
      #busy {
        position: absolute;
        left: 50%;
        top: 50%;
        transform: translate(-50%, -50%);
        background: #071e2bda;
        padding: 8px 20px;
        z-index: 5;
        border-radius: 6px;
      }
      .bar {
        gap: 17px;
        padding: 13px 18px;
        background: #122d3a;
      }
      .control {
        gap: 3px;
      }
      .control button {
        padding: 8px 11px;
        white-space: nowrap;
      }
      .control svg {
        height: 20px;
        width: 20px;
        margin: 0;
      }
      #play {
        min-width: 89px;
        background: var(--mint);
        color: #0c222d;
        font-weight: 700;
        margin-right: 4px;
      }
      #play:hover {
        background: #a4f4e3;
      }
      #play svg {
        width: 15px;
        height: 15px;
        vertical-align: -2px;
        fill: currentColor;
        stroke: none;
        margin-right: 8px;
      }
      .time {
        font: 14px/1.1 var(--mono);
        white-space: nowrap;
      }
      .time b {
        font-weight: 500;
        color: white;
      }
      .time i {
        font-style: normal;
        color: var(--sub);
      }
      #seek {
        appearance: none;
        border-radius: 0;
        cursor: pointer;
        min-width: 40px;
        width: 100%;
        height: 30px;
        background: linear-gradient(to right, var(--mint) 0 var(--seen), #416371 var(--seen) 100%) center/100%
          5px no-repeat;
        margin: 0;
      }
      #seek::-webkit-slider-thumb {
        appearance: none;
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: var(--fg);
        box-shadow: 0 0 0 3px #19585144;
      }
      #seek::-moz-range-thumb {
        width: 15px;
        height: 15px;
        border: 0;
        border-radius: 50%;
        background: var(--fg);
      }
      #speed {
        font: 14px var(--mono);
        min-height: 36px;
        padding-left: 11px;
      }
      .chapter {
        justify-content: space-between;
        margin: 15px 0 17px;
        gap: 16px;
      }
      .byline {
        font-size: 13px;
        color: var(--sub);
      }
      .byline b {
        font: 600 13px var(--mono);
        color: var(--mint);
        margin-right: 10px;
      }
      .steps {
        gap: 8px;
        flex-wrap: wrap;
      }
      .steps button {
        font-size: 13px;
        border: 1px solid var(--line);
        padding: 7px 11px;
        min-height: 37px;
      }
      .steps button[aria-current='true'] {
        color: var(--mint);
        border-color: #58b3ac;
      }
      .steps small {
        color: #9ebbc6;
        font: 13px var(--mono);
        margin-right: 7px;
      }
      .feedback {
        display: grid;
        grid-template-columns: 1fr auto;
        border-top: 1px solid var(--line);
        border-bottom: 1px solid var(--line);
        padding: 20px 0;
        align-items: center;
        gap: 16px;
        line-height: 1.7;
      }
      .feedback h2 {
        line-height: 1.5;
        font-size: 18px;
        font-weight: 600;
        letter-spacing: 0.15px;
      }
      .feedback p {
        font-size: 14px;
        color: #c8dade;
        margin-top: 5px;
      }
      #counts {
        font-variant-numeric: tabular-nums;
        color: var(--mint);
        font-size: 15px;
        text-align: right;
        padding-left: 20px;
      }
      #counts small {
        color: var(--sub);
        font-size: 13px;
        display: block;
        margin-bottom: 3px;
      }
      footer {
        color: #a2bbc5;
        padding: 18px 0 32px;
        font-size: 13px;
        line-height: 1.85;
      }
      footer a {
        color: inherit;
      }
      @media (max-width: 920px) {
        nav,
        main,
        footer {
          width: calc(100% - 44px);
        }
        .group button {
          min-width: 55px;
          padding: 8px 11px;
        }
        .by {
          padding: 21px 0 16px;
        }
        .bar {
          gap: 10px;
          padding: 10px 12px;
        }
        .control button {
          padding-inline: 6px;
        }
        .bar .label {
          gap: 4px;
        }
        .chapter {
          flex-wrap: wrap;
          gap: 10px;
        }
        canvas {
          height: clamp(282px, 46vw, 430px);
        }
        .wipe canvas {
          height: min(62vw, 485px);
        }
      }
      @media (max-width: 680px) {
        nav,
        main,
        footer {
          width: calc(100% - 32px);
        }
        .by {
          display: block;
          padding-top: 18px;
        }
        .by p {
          font-size: 13px;
        }
        .by .group {
          margin-top: 16px;
        }
        .group button {
          flex: 1;
        }
        .tools {
          gap: 10px;
        }
        .tools > .label {
          flex: auto;
          gap: 7px;
          font-size: 13px;
        }
        .tools > .label select {
          flex: 1;
          min-width: 0;
        }
        .label select {
          padding: 7px 26px 7px 9px;
          font-size: 13px;
        }
        .side {
          flex: 0 1 auto;
          gap: 6px;
        }
        .side .group {
          gap: 2px;
        }
        .side button {
          min-width: 0;
          padding: 7px 12px;
          font-size: 13px;
          min-height: 32px;
        }
        .caption {
          inset: 8px 6px auto;
        }
        .cap,
        .badge {
          font-size: 11px;
          padding: 4px 7px;
        }
        canvas {
          height: clamp(175px, 50vw, 310px);
        }
        .stage.full canvas {
          height: min(85vw, 400px);
        }
        .wipe canvas {
          height: min(100vw, 435px);
        }
        .stage.wipe.full canvas {
          height: min(139vw, 540px);
        }
        .bar {
          display: grid;
          grid-template-columns: 1fr auto auto;
          gap: 5px 10px;
          padding: 5px 10px 10px;
        }
        .time {
          font-size: 13px;
        }
        .control {
          gap: 0;
        }
        .control button {
          padding: 8px 5px;
        }
        #play {
          min-width: 71px;
          font-size: 13px;
          margin-right: 2px;
        }
        #play svg {
          margin-right: 5px;
        }
        #seek {
          grid-column: 1/-1;
          grid-row: 1;
        }
        .bar .label select {
          min-height: 32px;
          padding-inline: 9px 22px;
          font-size: 13px;
        }
        .bar .label:after {
          right: 10px;
        }
        .brand {
          gap: 8px;
        }
        .brand .ver,
        .tools > label > span,
        .side svg {
          display: none;
        }
        .links {
          gap: 13px;
        }
        .links a {
          font-size: 12px;
        }
        .feedback {
          grid-template-columns: 1fr;
          gap: 10px;
        }
        #counts {
          text-align: left;
          padding: 0;
        }
        #counts small {
          display: inline-block;
          margin-right: 13px;
        }
        .chapter {
          margin: 13px 0;
        }
        .steps {
          gap: 5px;
        }
        .steps button {
          font-size: 12px;
          padding: 5px 8px;
        }
        .steps small {
          font-size: 11px;
          margin-right: 4px;
        }
        .byline {
          font-size: 12px;
        }
      }
      @media (max-width: 395px) {
        nav,
        main,
        footer {
          width: calc(100% - 24px);
        }
        .side button {
          padding-inline: 8px;
        }
        .steps button {
          padding: 6px;
        }
        .steps {
          gap: 4px;
        }
        .steps small {
          display: none;
        }
        .control svg {
          width: 17px;
        }
        .bar {
          gap: 5px;
          padding-inline: 7px;
        }
        #play {
          min-width: 58px;
        }
        #play svg {
          display: none;
        }
        #speed {
          max-width: 61px;
        }
        .bar .time {
          font-size: 12px;
        }
      }
      @media (max-width: 350px) {
        .side button {
          padding-inline: 6px;
        }
        .side .group {
          padding: 2px;
        }
        .tools {
          gap: 5px;
        }
        .side {
          gap: 4px;
        }
        .label select {
          padding-inline: 7px 22px;
        }
      }
    </style>
  </head>
  <body>
    <nav aria-label="验收资料导航">
      <div class="brand">
        <svg viewBox="0 0 32 32" aria-hidden="true">
          <path d="M3 3h6v20h9v6H3z" fill="currentColor" />
          <path
            d="m12 3 6 0 4.5 7.3L27 3h5l-7 11.4 7 11.4h-5.8l-4.1-7-2.1 3.5h-6L19.2 14z"
            fill="#e5f8f6"
          /></svg
        ><strong>LiveX</strong><span class="ver">/ 本机验收</span>
      </div>
      <div class="links">@@NAV@@</div>
    </nav>
    <main>
      <div class="by">
        <div>
          <h1>试穿动作回放</h1>
          <p>同一段动作，同一组姿态。切换商品，逐帧检查贴合与遮挡。</p>
        </div>
        <div class="group" aria-label="商品" role="group" id="product">
          <button data-value="0" aria-pressed="true">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 6.5 9 3c1.5 3.6 4.5 3.6 6 0l6 3.5 1 5-4 .9V21H6v-8.6l-4-.9z" />
              <path d="M9.8 10h4.1l-2.5 5.3" /></svg
            >球衣
          </button>
          <button data-value="1" aria-pressed="false">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7 5 9 2h6l2 3 3 1.7 2 12.8-4 .5-2-9 .3 10H7.7L8 11l-2 9-4-.5 2-12.8z" />
              <path d="m8 5 4 2 4-2m-4 2v14M8 14h8M8 10h8" /></svg
            >外套
          </button>
          <button data-value="2" aria-pressed="false">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M2 10c5 2 6 1 7-3l7 5c2 1 6 .8 6 4v2H2zM2 15l20 1m-10-7-1 2m4 0-1 2" /></svg
            >跑鞋
          </button>
        </div>
      </div>
      <div class="tools">
        <label class="label"
          ><span>左侧对照</span
          ><select id="reference" aria-label="左侧对照">
            <option value="old">@@BASE@@ 版</option>
            <option value="source">原始画面</option>
            <option value="mesh">@@CURRENT@@ 不补边</option>
          </select></label
        >
        <div class="side">
          <div class="group" id="layout" aria-label="对照方式" role="group">
            <button data-value="pair" aria-pressed="true">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="2" y="4" width="8" height="16" rx="1" />
                <rect x="14" y="4" width="8" height="16" rx="1" /></svg
              >并排</button
            ><button data-value="wipe" aria-pressed="false">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 2v20M9 5H3v14h6m6 0h6V5h-6M5 12h4m6 0h4" /></svg
              >滑动
            </button>
          </div>
          <div class="group" id="zoom" aria-label="取景" role="group">
            <button data-value="focus" aria-pressed="true">局部</button
            ><button data-value="full" aria-pressed="false">全身</button>
          </div>
        </div>
      </div>
      <div class="viewport">
        <div class="stage" id="stage">
          <figure class="view before">
            <canvas id="left" aria-label="对照画面"></canvas>
            <figcaption class="caption">
              <span class="cap" id="refLabel">@@BASE@@ 版</span
              ><span class="badge" id="leftFlag" hidden>未绘制</span>
            </figcaption>
          </figure>
          <figure class="view after">
            <canvas id="right" aria-label="当前画面"></canvas>
            <figcaption class="caption">
              <span class="cap latest">@@CURRENT@@ 版</span><span class="badge" id="rightFlag" hidden>未绘制</span>
            </figcaption>
          </figure>
          <div id="curtain">
            <input
              id="reveal"
              type="range"
              min="0"
              max="100"
              value="50"
              aria-label="左右拖动分隔线查看同一帧"
            />
            <div class="divider" aria-hidden="true">
              <span
                ><svg
                  width="20"
                  height="20"
                  viewBox="0 0 20 20"
                  stroke="currentColor"
                  fill="none"
                  stroke-width="1.75"
                >
                  <path d="m7 5-5 5 5 5m6 0 5-5-5-5" /></svg
              ></span>
            </div>
          </div>
          <span id="busy" role="status">正在读取本机画面</span>
        </div>
        <div class="bar">
          <div class="control">
            <button id="play" type="button">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path id="symbol" d="M3 1 15 8 3 15Z" /></svg
              ><span>播放</span>
            </button>
            <button id="prev" aria-label="上一帧" title="上一帧">
              <svg viewBox="0 0 22 22"><path d="M5 4v14M17 5l-9 6 9 6Z" /></svg>
            </button>
            <button id="next" aria-label="下一帧" title="下一帧">
              <svg viewBox="0 0 22 22"><path d="M17 4v14M5 5l9 6-9 6Z" /></svg>
            </button>
          </div>
          <input id="seek" type="range" min="0" max="64" value="6" step="1" aria-label="选择画面" />
          <output class="time" id="time" for="seek" aria-live="off"><b>1.2</b><i> / 13.0 s</i></output>
          <label class="label"
            ><select id="speed" aria-label="回放速度">
              <option value=".5">0.5×</option>
              <option value="1" selected>1×</option>
              <option value="1.5">1.5×</option>
            </select></label
          >
        </div>
      </div>
      <div class="chapter">
        <div class="steps" id="anchors" role="group" aria-label="动作片段">
          <button data-at="6"><small>06</small>抬臂</button><button data-at="11"><small>11</small>深蹲</button
          ><button data-at="23"><small>23</small>站直</button
          ><button data-at="38"><small>38</small>再次下蹲</button>
        </div>
        <p class="byline"><b id="tick"></b><span id="activity">就绪</span></p>
      </div>
      <section class="feedback" aria-live="polite">
        <div>
          <h2 id="tip"></h2>
          <p id="detail"></p>
        </div>
        <div id="counts"></div>
      </section>
    </main>
    <footer>
      <p>
        按原片每秒 5 帧取样，编号从 00 到
        64。局部取景随参考肩高变化，两版使用相同范围。姿态未稳定时保留原画面。可用左右键逐帧查看，空格播放或暂停。
      </p>
      <p>
        <a href="fitting-motion.json">遮挡与覆盖统计</a
        >取自同一次绘制的原始像素。本页采用压缩预览，不能证明实际合身。
        <a href="motion-frames.json">查看帧清单</a> · 样片来自
        <a
          href="https://github.com/tensorflow/tfjs-models/tree/6a9a5e8a7f50421ff6310bd1db566b5929ba1ec3/pose-detection/test_data"
          >TensorFlow.js Models</a
        >，仅供本机验收。
      </p>
    </footer>
    <script id="data" type="application/json">
      @@DATA@@
    </script>
    <script>
      (() => {
        const $ = (s) => document.getElementById(s),
          info = JSON.parse($('data').textContent);
        const frames = info.steps,
          items = ['球衣', '外套', '跑鞋'];
        const labels = {
          old: '@@BASE@@ 版',
          source: '原始画面',
          mesh: '@@CURRENT@@ 不补边',
        };
        const notes = [
          [
            '查看前臂和短袖的遮挡',
            '在抬臂、下蹲和转身时看手腕是否露在袖口外，手臂是否遮住胸前号码。领口与肩部边缘仍可能露出原衣。',
          ],
          [
            '查看立领和袖口的位置',
            '在低头和下蹲时看衣领是否挡住下巴。检查弯肘处、袖口和手腕，站直时留意两肩与原衣的边缘。',
          ],
          [
            '查看鞋跟、脚尖与朝向',
            '检查站立和下蹲时两只鞋是否保持各自的方向。姿态置信度不足时可能不绘制。鞋底与地面接触仅作外观预览。',
          ],
        ];
        let state = { product: '0', layout: window.innerWidth <= 640 ? 'wipe' : 'pair', zoom: 'focus' };
        let target = 6,
          seq = 0,
          timer,
          playing = false;
        const cache = new Map();
        const fmt = (i) => String(i).padStart(2, '0');
        function load(frame, ref) {
          const url = './motion-frames/p' + fmt(frame) + '-' + ref + '.webp';
          if (!cache.has(url)) {
            const img = new Image();
            img.decoding = 'async';
            img.src = url;
            cache.set(
              url,
              img.decode().then(() => img)
            );
            if (cache.size > 42) cache.delete(cache.keys().next().value);
          }
          return cache.get(url);
        }
        function selected(i) {
          const row = frames[i],
            k = Number(state.product);
          const ref = $('reference').value;
          const left = ref === 'source' ? 0 : ref === 'mesh' ? 7 + k : 1 + k;
          return row.ready ? [left, 4 + k] : [0, 0];
        }
        function playingState(next) {
          clearTimeout(timer);
          playing = next;
          $('play').querySelector('span').textContent = playing ? '暂停' : '播放';
          $('symbol').setAttribute('d', playing ? 'M3 1H7V15H3ZM10 1H14V15H10Z' : 'M3 1 15 8 3 15Z');
        }
        function later() {
          clearTimeout(timer);
          if (playing)
            timer = setTimeout(
              () => draw((target + 1) % frames.length),
              1000 / info.rate / Number($('speed').value)
            );
        }
        function jump(i) {
          playingState(false);
          draw(Math.min(64, Math.max(0, i)));
        }
        function paint(canvas, img, k, top) {
          const [x, y, w, h] =
            state.zoom === 'full' ? [0, 0, 432, 768] : k === 2 ? [88, 455, 270, 245] : [60, top, 312, 345];
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
          canvas.getContext('2d', { alpha: false }).drawImage(img, x, y, w, h, 0, 0, w, h);
        }
        function updateLabel(flag, active, ready) {
          flag.hidden = !!active;
          flag.textContent = ready ? '未绘制' : '等待姿态稳定';
        }
        async function draw(i) {
          const serial = ++seq,
            k = Number(state.product),
            ref = $('reference').value,
            row = frames[i];
          target = i;
          $('seek').value = i;
          $('seek').style.setProperty('--seen', (i / 64) * 100 + '%');
          $('seek').setAttribute('aria-valuetext', '第 ' + i + ' 帧，' + (i / info.rate).toFixed(1) + ' 秒');
          try {
            const [a, b] = await Promise.all(selected(i).map((j) => load(i, j)));
            if (serial !== seq) return;
            paint($('left'), a, k, row.top);
            paint($('right'), b, k, row.top);
            $('refLabel').textContent = labels[ref];
            $('left').setAttribute('aria-label', labels[ref] + ' · ' + items[k] + ' · ' + fmt(i));
            $('right').setAttribute('aria-label', '@@CURRENT@@ 版 · ' + items[k] + ' · ' + fmt(i));
            updateLabel(
              $('leftFlag'),
              ref === 'source' || (ref === 'old' ? row.old : row.current)?.[k],
              row.ready
            );
            updateLabel($('rightFlag'), row.current?.[k], row.ready);
            $('tick').textContent = '帧 ' + fmt(i) + ' / 64';
            $('activity').textContent = !row.ready
              ? '等待姿态稳定'
              : row.mask
                ? '人体分层已启用'
                : '使用姿态轮廓';
            $('time').querySelector('b').textContent = (i / info.rate).toFixed(1);
            $('prev').disabled = i === 0;
            $('next').disabled = i === 64;
            for (const el of $('anchors').children)
              el.setAttribute('aria-current', String(+el.dataset.at === i));
            $('busy').hidden = true;
            $('stage').dataset.frame = String(i);
            $('stage').dataset.view = [k, ref, state.layout, state.zoom].join('-');
            for (const j of [1, 2]) {
              const n = (i + j) % frames.length;
              for (const index of selected(n)) load(n, index).catch(() => {});
            }
            later();
          } catch (e) {
            if (serial !== seq) return;
            playingState(false);
            $('busy').textContent = '缺少本机复核画面，请核对 motion-frames 目录。';
            $('busy').hidden = false;
          }
        }
        function update() {
          const k = Number(state.product);
          for (const group in state)
            for (const button of $(group).children)
              button.setAttribute('aria-pressed', String(button.dataset.value === state[group]));
          const mesh = $('reference').querySelector('[value=mesh]');
          if (k === 2 && mesh.selected) $('reference').value = 'old';
          mesh.disabled = k === 2;
          $('stage').classList.toggle('wipe', state.layout === 'wipe');
          $('stage').classList.toggle('full', state.zoom === 'full');
          const current = frames.filter((x) => x.current?.[k]).length,
            previous = frames.filter((x) => x.old?.[k]).length;
          const ref = $('reference').value;
          $('tip').textContent = ref === 'mesh' ? '查看衣身边缘补齐的范围' : notes[k][0];
          $('detail').textContent =
            ref === 'mesh'
              ? '左右均用 @@CURRENT@@ 版网格。右侧启用@@COMPOSITE@@，关注肩线、腋下和腰侧。两侧都保留前景遮挡，变化只占画面的一小部分。'
              : notes[k][1];
          $('counts').innerHTML =
            '<small>姿态稳定的 ' +
            info.ready +
            ' 帧中</small>@@BASE@@ 绘制 ' +
            previous +
            ' 帧 · @@CURRENT@@ 绘制 ' +
            current +
            ' 帧';
          draw(target);
        }
        function toggle() {
          playingState(!playing);
          if (playing) {
            if (target === 64) draw(0);
            else later();
          }
        }
        for (const group in state)
          for (const el of $(group).children)
            el.addEventListener('click', () => {
              state[group] = el.dataset.value;
              update();
            });
        for (const b of $('anchors').children) b.addEventListener('click', () => jump(+b.dataset.at));
        $('reference').addEventListener('change', update);
        $('seek').addEventListener('input', (e) => jump(Number(e.target.value)));
        $('prev').addEventListener('click', () => jump(target - 1));
        $('next').addEventListener('click', () => jump(target + 1));
        $('speed').addEventListener('change', later);
        $('play').addEventListener('click', toggle);
        $('reveal').addEventListener('input', (e) => {
          const amount = Number(e.target.value);
          $('stage').style.setProperty('--divider', amount + '%');
          $('stage').style.setProperty('--cut', 100 - amount + '%');
        });
        document.addEventListener('visibilitychange', () => {
          if (document.hidden) playingState(false);
        });
        document.addEventListener('keydown', (e) => {
          if (e.altKey || e.metaKey || e.ctrlKey || /^(INPUT|SELECT|BUTTON|A)$/.test(e.target.tagName))
            return;
          if (e.key === 'ArrowRight') jump(target + 1);
          else if (e.key === 'ArrowLeft') jump(target - 1);
          else if (e.key === ' ') toggle();
          else return;
          e.preventDefault();
        });
        update();
      })();
    </script>
  </body>
</html>
