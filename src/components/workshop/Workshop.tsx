'use client';

import { useState } from 'react';
import { MessageTab } from './MessageTab';
import { ModelsTab } from './ModelsTab';
import type { WorkshopData } from './model';
import { RunTab } from './RunTab';

type Tab = 'models' | 'message' | 'run';
const TABS: [Tab, string, string][] = [
  ['models', 'הדגמים', 'כל מידה שהבוט מצייר בה, עם דוגמה. משנים את הטקסט ורואים מיד מה יוצא - בלי לשאול את קלוד.'],
  ['message', 'הודעה חופשית', 'הודעה כמו שלקוח היה כותב, דרך הבוט האמיתי, וכל מה שהבוט עשה איתה.'],
  ['run', 'ריצת בדיקה', 'הודעות לקוח קבועות שעברו דרך הבוט, ומה יצא בכל אחת לעומת מה שציפינו.'],
];

/** The workshop page: three tabs. Every tab stays mounted, so moving between them keeps what was typed and drawn. */
export function Workshop({ data }: { data: WorkshopData }) {
  const [tab, setTab] = useState<Tab>('models');
  const [draft, setDraft] = useState<{ text: string; n: number } | null>(null);
  const about = TABS.find((t) => t[0] === tab)?.[2];

  return (
    <div className="container-x py-8">
      <h1 className="text-3xl font-bold text-ink">בדיקת החותמות של הבוט</h1>
      <div role="tablist" aria-label="חלקי הדף" className="mt-5 flex flex-wrap gap-2">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`ws-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`ws-panel-${id}`}
            className={`chip ${tab === id ? 'chip-on' : ''}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="mt-3 mb-6 text-[15px] text-muted">{about}</p>

      <div role="tabpanel" id="ws-panel-models" aria-labelledby="ws-tab-models" hidden={tab !== 'models'}>
        <ModelsTab data={data} />
      </div>
      <div role="tabpanel" id="ws-panel-message" aria-labelledby="ws-tab-message" hidden={tab !== 'message'}>
        <MessageTab data={data.editor} draft={draft} />
      </div>
      <div role="tabpanel" id="ws-panel-run" aria-labelledby="ws-tab-run" hidden={tab !== 'run'}>
        <RunTab
          data={data.editor}
          active={tab === 'run'}
          onOpen={(text) => {
            setDraft((d) => ({ text, n: (d?.n ?? 0) + 1 }));
            setTab('message');
          }}
        />
      </div>
    </div>
  );
}
