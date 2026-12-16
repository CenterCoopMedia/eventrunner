import { useEffect, useLayoutEffect, useState } from 'react';
import { loadLatestUpdatesBlock } from '../components/blocks/registry.jsx';
import { usePublicContent } from '../contexts/PublicLanguageProvider.jsx';
import { streamAnswers } from './contentSource.js';
import { withoutSwitchedOffLinks } from './linkTargets.js';

const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function usePageSectionBlocks(sections, features) {
  const { pages, getSectionBlocks, setLatestUpdatesPending } = usePublicContent();
  const sectionsById = new Map();
  let needsUpdates = false;
  for (const { id } of sections) {
    const blocks = withoutSwitchedOffLinks(getSectionBlocks(id), features, pages);
    sectionsById.set(id, blocks);
    if (features?.updates && blocks.some((block) => block.blockType === 'latest_updates')) needsUpdates = true;
  }
  const [withUpdates, setWithUpdates] = useState(null);
  const expectsUpdates = needsUpdates && streamAnswers('cmsUpdates');

  useBeforePaint(() => {
    if (!expectsUpdates) return undefined;
    setLatestUpdatesPending?.(true);
    return () => setLatestUpdatesPending?.(false);
  }, [expectsUpdates, setLatestUpdatesPending]);

  useEffect(() => {
    if (!needsUpdates) return undefined;
    let active = true;
    let unsubscribe;
    const settle = () => { if (active) setLatestUpdatesPending?.(false); };
    loadLatestUpdatesBlock().then(({ subscribeLatestUpdates }) => {
      if (!active) return;
      unsubscribe = subscribeLatestUpdates((resolveBlock) => {
        if (active) setWithUpdates(() => resolveBlock);
      }, settle);
    }, (error) => {
      settle();
      if (active) console.warn('Latest updates block could not load.', error);
    });
    return () => {
      active = false;
      unsubscribe?.();
      setWithUpdates(null);
    };
  }, [needsUpdates, setLatestUpdatesPending]);

  return (id) => (sectionsById.get(id) ?? []).flatMap((block) => {
    if (block.blockType !== 'latest_updates') return [block];
    return needsUpdates && withUpdates ? withUpdates(block) : [];
  });
}
