import { Fragment, ReactNode } from 'react';

/** Bullet text with **bold** key terms (the only markup summaries use). */
export const RichText = ({ text }: { text: string }) => {
	const parts = text.split(/(\*\*[^*]+\*\*)/g);
	const out: ReactNode[] = parts.map((p, i) => {
		if (/^\*\*[^*]+\*\*$/.test(p)) return <strong key={i}>{p.slice(2, -2)}</strong>;
		return <Fragment key={i}>{p.replace(/\*\*/g, '')}</Fragment>;
	});
	return <>{out}</>;
};
