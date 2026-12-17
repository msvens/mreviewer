import {
	BookOpen,
	ClipboardDocumentCheck,
	CommandLine,
	DocumentText,
	Home,
	type IconSource
} from 'svelte-hero-icons';

export interface NavItem {
	name: string;
	href: string;
	icon: IconSource;
}

export const navigation: NavItem[] = [
	{ name: 'Overview', href: '/', icon: Home },
	{ name: 'Runs', href: '/runs', icon: CommandLine },
	{ name: 'Drafts', href: '/drafts', icon: DocumentText },
	{ name: 'Proposals', href: '/proposals', icon: ClipboardDocumentCheck },
	{ name: 'Conventions', href: '/conventions', icon: BookOpen }
];

/** Overview matches only `/`; every other item matches its href and anything below it. */
export function isActiveRoute(pathname: string, href: string): boolean {
	return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}
