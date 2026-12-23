import { describe, expect, it } from 'vitest';
import { buildFlatTasks } from '../../../src/renderer/lib/taskViewModel';

describe('区切りなし表示（CHG-166）', () => {
  const open = [
    { id: 'T-0003', title: '保留', sort_order: 30, due_date: '2026-12-22' },
    { id: 'T-0001', title: '仕掛', sort_order: 10, due_date: null },
  ];
  const completed = [{ id: 'T-0002', title: '完了', sort_order: 20, status: 'done', due_date: '2026-12-21' }];
  const ids = (showCompleted, sort) => buildFlatTasks(open, completed, showCompleted, sort).map((task) => task.id);

  it('未完了だけを、進捗で分けずに標準の並び順で並べる', () => {
    expect(ids(false, { key: 'order' })).toEqual(['T-0001', 'T-0003']);
  });
  it('完了を含めると並び順に従って混在させる', () => {
    expect(ids(true, { key: 'order' })).toEqual(['T-0001', 'T-0002', 'T-0003']);
  });
  it('完了を含めても日付順では未設定を末尾に置く', () => {
    expect(ids(true, { key: 'date', direction: 'desc' })).toEqual(['T-0003', 'T-0002', 'T-0001']);
  });
});
