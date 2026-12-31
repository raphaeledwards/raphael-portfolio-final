import React, { useState, useEffect, useRef } from 'react';
import { Flame } from 'lucide-react';
import { changeReaction } from '../services/contentService';

const ReactionButton = ({ collectionName, docId, initialCount = 0, onReaction }) => {
    const [count, setCount] = useState(initialCount);
    const [hasReacted, setHasReacted] = useState(false);
    const [isAnimating, setIsAnimating] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const saving = useRef(false); // state updates too late to stop clicks in the same tick
    const storageKey = `reacted_${collectionName}_${docId}`;

    useEffect(() => {
        // The browser remembers the visitor's own reaction, so they can undo it later
        setHasReacted(Boolean(localStorage.getItem(storageKey)));
        setCount(initialCount);
    }, [storageKey, initialCount]);

    useEffect(() => {
        if (!isAnimating) return;
        const timer = setTimeout(() => setIsAnimating(false), 1000);
        return () => clearTimeout(timer);
    }, [isAnimating]);

    const show = (reacted, newCount) => {
        // Storage first: syncing the parent makes other views re-read it
        if (reacted) localStorage.setItem(storageKey, 'true');
        else localStorage.removeItem(storageKey);
        setHasReacted(reacted);
        setCount(newCount);
        // Notify parent to sync other views (e.g. List view vs Modal view)
        if (onReaction) onReaction(newCount);
    };

    const handleReaction = async (e) => {
        e.stopPropagation();
        if (saving.current) return;
        saving.current = true;

        const reacting = !hasReacted;
        const delta = reacting ? 1 : -1;

        // Optimistic UI update, reverted if the write fails
        show(reacting, Math.max(0, count + delta));
        setIsAnimating(reacting);
        setIsSaving(true);
        try {
            await changeReaction(collectionName, docId, delta);
        } catch (error) {
            console.error("Failed to sync reaction:", error);
            show(!reacting, count);
        } finally {
            saving.current = false;
            setIsSaving(false);
        }
    };

    return (
        <button
            onClick={handleReaction}
            disabled={isSaving}
            aria-pressed={hasReacted}
            className={`group relative flex items-center gap-2 px-3 py-1.5 rounded-full transition-all duration-300 ${hasReacted
                ? 'bg-rose-500/10 text-rose-500 hover:bg-rose-500/20'
                : 'bg-neutral-800 text-neutral-400 hover:bg-rose-500 hover:text-white'
                }`}
            aria-label="React to this post"
        >
            <div className={`relative ${isAnimating ? 'animate-[bounce_0.5s_infinite]' : ''}`}>
                <Flame
                    size={16}
                    className={`transition-all duration-300 ${hasReacted ? 'fill-rose-500' : 'group-hover:scale-110'}`}
                />
                {isAnimating && (
                    <div className="absolute inset-0 animate-ping opacity-75">
                        <Flame size={16} className="fill-rose-500 text-rose-500" />
                    </div>
                )}
            </div>
            <span className={`text-xs font-bold font-mono ${isAnimating ? 'scale-110 text-white' : ''} transition-transform`}>
                {count > 0 ? count : ''}
            </span>
        </button>
    );
};

export default ReactionButton;
