import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../popup/style.css';

/** 装完扩展自动打开的欢迎页(background 的 onInstalled 只在 reason==='install' 时开)。
 *  只解决一件事:Chrome 装完不会把图标 pin 到工具栏,新用户根本找不到 webXport 在哪。
 *  放扩展内不放官网:零部署、离线可用、能直接用 chrome.runtime.getURL 拿到真图标给他认。 */
function Welcome() {
  const [pinned, setPinned] = useState(false);
  const iconUrl = chrome.runtime.getURL('icons/icon-128.png');

  return (
    <div className="min-h-screen flex items-start justify-center py-12 px-6">
      <div className="w-full max-w-[560px] flex flex-col gap-5">
        <div className="flex items-center gap-3">
          <img src={iconUrl} alt="webXport" className="w-12 h-12 rounded-xl" />
          <div>
            <div className="text-2xl font-semibold">webXport 装好了</div>
            <div className="text-sm text-neutral-600 mt-0.5">
              还差 2 步就能用起来。第 1 步在这个页面上做，第 2 步在插件里。
            </div>
          </div>
        </div>

        {!pinned ? (
          <div className="glass-card p-6 flex flex-col gap-4">
            <div className="text-lg font-semibold">第 1 步 把 webXport 钉到工具栏</div>
            <div className="text-sm text-neutral-700 leading-relaxed">
              Chrome 装完插件不会自动把图标放出来，它被收在浏览器右上角那个拼图图标里面。
            </div>

            <PinDiagram iconUrl={iconUrl} />

            <ol className="text-sm text-neutral-700 leading-relaxed flex flex-col gap-1.5 list-decimal pl-5">
              <li>点浏览器右上角的拼图图标</li>
              <li>在弹出的列表里找到 webXport</li>
              <li>点它右边的图钉</li>
            </ol>

            <div className="text-sm text-neutral-700 leading-relaxed">
              钉住之后，地址栏右边会一直有一个红色的 W，那就是 webXport。
            </div>

            <button
              onClick={() => setPinned(true)}
              className="btn-primary self-start px-5 py-2.5 text-sm"
            >
              钉好了，下一步
            </button>
          </div>
        ) : (
          <div className="glass-card p-6 flex flex-col gap-4">
            <div className="text-lg font-semibold">第 2 步 点右上角那个红色的 W</div>

            <div className="flex items-center gap-3 rounded-xl bg-white/70 border border-white/70 px-4 py-3">
              <ArrowUpRight />
              <img src={iconUrl} alt="webXport" className="w-9 h-9 rounded-lg" />
              <div className="text-sm text-neutral-700 leading-relaxed">找的就是它，在地址栏右边</div>
            </div>

            <div className="text-sm text-neutral-700 leading-relaxed">
              浏览器不让插件替你点开自己的窗口，这一下得你自己来。
            </div>
            <div className="text-sm text-neutral-700 leading-relaxed">
              点开之后里面有 4 步引导带着走，第 1 步是录一条脚本。
            </div>

            <button
              onClick={() => setPinned(false)}
              className="btn-ghost self-start px-4 py-2 text-sm"
            >
              没看到？回去看怎么钉
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** 指向浏览器右上角的示意图:纯 SVG + CSS,不引外部图片(扩展内没有现成截图,
 *  外链图在离线/被墙时是个空框)。画的是工具栏一角 = 地址栏 + 拼图图标 + 一枚图钉。 */
function PinDiagram({ iconUrl }: { iconUrl: string }) {
  return (
    <div className="rounded-xl border border-white/70 bg-white/60 p-4">
      <div className="flex items-center gap-2">
        <div className="flex-1 h-8 rounded-full bg-neutral-200/70" />
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" className="shrink-0">
          <rect x="1" y="1" width="22" height="22" rx="6" fill="#e5e7eb" />
          <path
            d="M9.5 6.2a1.8 1.8 0 1 1 3.6 0v.6h1.7c.5 0 .9.4.9.9v1.7h.6a1.8 1.8 0 1 1 0 3.6h-.6v1.7c0 .5-.4.9-.9.9h-1.9v-.5a1.6 1.6 0 1 0-3.2 0v.5H7.8a.9.9 0 0 1-.9-.9v-1.9h.5a1.6 1.6 0 1 0 0-3.2h-.5V7.7c0-.5.4-.9.9-.9h1.7v-.6Z"
            fill="#6b7280"
          />
        </svg>
        <div className="w-7 h-7 rounded-full bg-neutral-200/70 shrink-0" />
      </div>
      <div className="flex items-center justify-end gap-2 mt-3 pr-9">
        <div className="text-xs text-neutral-600">拼图图标在这儿</div>
        <svg width="22" height="34" viewBox="0 0 22 34" fill="none" className="shrink-0">
          <path
            d="M4 32 C4 18, 10 10, 17 5"
            stroke="#0a84ff"
            strokeWidth="2"
            strokeLinecap="round"
            fill="none"
          />
          <path d="M17 5 L11 6.5 M17 5 L16.5 11" stroke="#0a84ff" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </div>
      <div className="mt-3 flex items-center gap-2 rounded-lg bg-white/80 border border-neutral-200 px-3 py-2">
        <img src={iconUrl} alt="" className="w-5 h-5 rounded" />
        <div className="text-xs text-neutral-700 flex-1">webXport</div>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
          <path
            d="M14.5 2.5 21.5 9.5 18.8 10.2 15.4 13.6 15.9 17.9 6.1 8.1 10.4 8.6 13.8 5.2 14.5 2.5Z"
            fill="#0a84ff"
          />
          <path d="M8.5 15.5 3 21" stroke="#0a84ff" strokeWidth="2" strokeLinecap="round" />
        </svg>
        <div className="text-xs text-[#0a84ff]">点这个图钉</div>
      </div>
    </div>
  );
}

function ArrowUpRight() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" className="shrink-0">
      <path d="M5 19 L18 6" stroke="#0a84ff" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M18 6 L10.5 6 M18 6 L18 13.5" stroke="#0a84ff" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<Welcome />);
