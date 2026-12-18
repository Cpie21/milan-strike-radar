'use client';

import { MIT_URL } from '../lib/mitUrl';

export default function DataUnavailable({lastSync}:{lastSync?:string}) {
  const date = lastSync ? new Date(lastSync) : null;
  const valid = date && Number.isFinite(date.getTime()) ? date : null;
  const time = valid?.toLocaleString('en-GB', {
    timeZone:'Europe/Rome', day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit',
  });
  const action = 'flex min-h-12 items-center justify-center rounded-xl border border-[#263d4d] px-5 py-3 text-center font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#263d4d]';
  return (
    <main lang="zh-CN" aria-labelledby="unavailable-title" className="flex min-h-dvh items-center justify-center bg-[#f6f5f1] px-6 py-12 text-[#263d4d]">
      <div className="w-full max-w-md space-y-6">
        <h1 id="unavailable-title" className="text-3xl font-semibold leading-tight">罢工数据暂不可用<span lang="en" className="mt-2 block text-xl font-normal">Strike data unavailable</span></h1>
        <p className="leading-relaxed">目前无法确认是否有罢工。出行前请查看交通部和运营商公告。</p>
        <p lang="en" className="leading-relaxed">We can’t confirm whether strikes are planned. Check official notices before you travel.</p>
        <p className="border-y border-[#263d4d]/25 py-4 text-sm">
          最后更新（罗马时间）/ <span lang="en">Last updated (Rome)</span><br />
          {valid ? <time dateTime={valid.toISOString()} className="font-semibold">{time}</time> : <strong>未知 / <span lang="en">Unknown</span></strong>}
        </p>
        <div className="flex flex-col gap-3">
          <a href={MIT_URL} className={action+' bg-[#263d4d] text-[#f6f5f1]'}>交通部公告 / Official source</a>
          <button type="button" onClick={()=>window.location.reload()} className={action}>重试 / Try again</button>
        </div>
      </div>
    </main>
  );
}
