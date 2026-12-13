import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@generated/speakersData.js', () => ({
  speakers: [
    { id: 'a', slug: 'ann', displayName: 'Ann Example', pronouns: 'she/her', headshotPath: 'old.jpg', bio: 'Snapshot bio.' },
    { id: 'b', slug: 'bo', displayName: 'Bo Example', pronouns: '', headshotPath: null, bio: '' },
  ],
}));

const serve = (record) => {
  const script = document.createElement('script');
  script.type = 'application/json';
  script.id = 'speaker-outline';
  script.textContent = JSON.stringify(record);
  document.head.append(script);
};

async function loadedSnapshot() {
  const snapshot = await import('./speakerSnapshot.js');
  await snapshot.loadSpeakerSnapshot();
  return snapshot.readSpeakerSnapshot();
}

describe('speaker snapshot and the served record (issue 1907)', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => document.getElementById('speaker-outline')?.remove());

  it('takes the served fields over a snapshot entry edited after the deploy', async () => {
    serve({ id: 'a', slug: 'ann', displayName: 'Ann Example Edited Since The Deploy', pronouns: 'they/them', headshotPath: null });
    const [ann, bo] = await loadedSnapshot();
    expect(ann).toEqual({
      id: 'a', slug: 'ann', displayName: 'Ann Example Edited Since The Deploy', pronouns: 'they/them', headshotPath: null, bio: 'Snapshot bio.',
    });
    expect(bo.displayName).toBe('Bo Example');
  });

  it('leaves the snapshot entry alone when its slug now belongs to another speaker', async () => {
    serve({ id: 'z', slug: 'ann', displayName: 'Zed Newcomer', headshotPath: 'zed.jpg' });
    const [ann] = await loadedSnapshot();
    expect(ann).toMatchObject({ id: 'a', displayName: 'Ann Example', headshotPath: 'old.jpg' });
  });

  it('keeps the snapshot when nothing is served, or the record is unreadable', async () => {
    expect((await loadedSnapshot())[0].displayName).toBe('Ann Example');
    vi.resetModules();
    const broken = document.createElement('script');
    broken.type = 'application/json';
    broken.id = 'speaker-outline';
    broken.textContent = '{';
    document.head.append(broken);
    expect((await loadedSnapshot())[0].displayName).toBe('Ann Example');
  });

  it('reads the served record only for its own slug', async () => {
    serve({ slug: 'ann', displayName: 'Ann Example' });
    const { readServedSpeaker } = await import('./speakerSnapshot.js');
    expect(readServedSpeaker('ann')?.displayName).toBe('Ann Example');
    expect(readServedSpeaker('bo')).toBeNull();
  });
});
