'use client';

import { useState, useEffect } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';
import {
    LayoutDashboard,
    FolderTree,
    Link as LinkIcon,
    ShoppingCart,
    ShoppingBag,
    Settings,
    Menu,
    X,
    LogOut,
    Loader2,
    Home,
    Shield,
    ArrowLeftRight,
    PhoneCall,
    Building2,
    FileText,
    UserX,
    MessageSquareWarning,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '@/contexts/AuthContext';
import { DocnowLogo } from '@/components/DocnowLogo';
import api, { getAccessToken } from '@/lib/api';
import { useFeatures } from '@/contexts/FeaturesContext';
import type { FeatureKey } from '@/lib/features';

type NavItem = {
    id: string;
    label: string;
    icon: any;
    href: string;
    badge?: string;
    /** Shown only while this feature flag is on for the viewer. */
    feature?: FeatureKey;
};

const navItems: NavItem[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, href: '/manager/dashboard' },
    { id: 'categories', label: 'Categories', icon: FolderTree, href: '/manager/categories' },
    { id: 'catalog', label: 'Product Descriptions', icon: FileText, href: '/manager/catalog' },
    { id: 'payment-links', label: 'Payment Links', icon: LinkIcon, href: '/manager/payment-links' },
    { id: 'orders', label: 'Orders', icon: ShoppingCart, href: '/manager/orders' },
    { id: 'abandoned-carts', label: 'Abandoned Carts', icon: ShoppingBag, href: '/manager/abandoned-carts' },
    { id: 'callbacks', label: 'Callbacks', icon: PhoneCall, href: '/manager/callbacks' },
    { id: 'corporate-inquiries', label: 'Corporate Inquiries', icon: Building2, href: '/manager/corporate-inquiries' },
    { id: 'consult-attendance', label: 'Consult No-shows', icon: UserX, href: '/manager/consult-attendance', feature: 'consult' },
    { id: 'follow-up-queries', label: 'Follow-up Queries', icon: MessageSquareWarning, href: '/manager/follow-up-queries', feature: 'consult' },
    { id: 'settings', label: 'Settings', icon: Settings, href: '/manager/settings' },
];

export default function ManagerLayout({ children }: { children: React.ReactNode }) {
    const router = useRouter();
    const pathname = usePathname();
    const { logout, isInitialized } = useAuth();
    const { features } = useFeatures();
    const visibleNav = navItems.filter((item) => !item.feature || features[item.feature]);
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const [managerName, setManagerName] = useState('Manager');
    const [userRole, setUserRole] = useState<string>('');

    // Auth guard — check MANAGER or SUPER_ADMIN role
    useEffect(() => {
        if (!isInitialized) return;

        const checkAuth = async () => {
            try {
                // Let api interceptor handle the token refresh if needed
                const res = await api.get('/manager/health');

                const data = res.data;
                setManagerName(data.manager || 'Manager');
                // Read role from localStorage for mode switching
                try {
                    const savedUser = localStorage.getItem('docnow_user');
                    if (savedUser) {
                        const parsed = JSON.parse(savedUser);
                        setUserRole(parsed.role || '');
                    }
                } catch { /* ignore */ }
                setIsLoading(false);
            } catch (err: any) {
                toast.error(`Manager access denied: ${err.response?.data?.error || 'Not authorized'}`);
                router.push('/');
            }
        };
        checkAuth();
    }, [router, isInitialized]);

    const handleLogout = () => {
        logout();
        router.push('/');
    };

    const getActiveItem = () => {
        const item = navItems.find((n) => pathname.startsWith(n.href));
        return item?.id || 'dashboard';
    };

    if (isLoading) {
        return (
            <div className="flex h-screen overflow-hidden" style={{ backgroundColor: '#F8F7FC' }}>
                {/* Show sidebar shell immediately for instant feedback */}
                <aside className="hidden lg:flex lg:flex-col w-64 flex-shrink-0" style={{ backgroundColor: '#4b2192' }}>
                    <div className="h-16 flex items-center px-6 border-b border-white/10">
                        <DocnowLogo
                            href="/manager/dashboard"
                            width={148}
                            height={36}
                            panel
                            imageClassName="max-h-9 w-auto"
                            subtitle="Manager Panel"
                            subtitleClassName="text-white/70"
                        />
                    </div>
                    <nav className="flex-1 px-3 py-4">
                        <ul className="space-y-1">
                            {visibleNav.map((item) => {
                                const Icon = item.icon;
                                return (
                                    <li key={item.id}>
                                        <div className="flex items-center gap-3 px-3 py-2.5 rounded-lg text-white/30">
                                            <Icon className="h-5 w-5 flex-shrink-0" />
                                            <span className="flex-1 text-sm">{item.label}</span>
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    </nav>
                </aside>
                <div className="flex-1 flex flex-col overflow-hidden">
                    <header className="h-16 bg-white border-b border-gray-200 flex-shrink-0 px-4 sm:px-6 lg:px-8 flex items-center">
                        <button className="lg:hidden p-2 hover:bg-gray-100 rounded-lg">
                            <Menu className="h-6 w-6" />
                        </button>
                    </header>
                    <main className="flex-1 flex items-center justify-center">
                        <div className="flex flex-col items-center gap-4">
                            <Loader2 className="h-8 w-8 animate-spin" style={{ color: '#4b2192' }} />
                            <p className="text-gray-600">Verifying manager access...</p>
                        </div>
                    </main>
                </div>
            </div>
        );
    }

    return (
        <div className="flex h-screen overflow-hidden" style={{ backgroundColor: '#F8F7FC' }}>
            {/* Sidebar — Desktop */}
            <aside className="hidden lg:flex lg:flex-col w-64 flex-shrink-0" style={{ backgroundColor: '#4b2192' }}>
                {/* Logo */}
                <div className="h-16 flex items-center px-6 border-b border-white/10">
                    <DocnowLogo
                        href="/manager/dashboard"
                        width={148}
                        height={36}
                        panel
                        imageClassName="max-h-9 w-auto"
                        subtitle="Manager Panel"
                        subtitleClassName="text-white/70"
                    />
                </div>

                {/* Navigation */}
                <nav className="flex-1 px-3 py-4 overflow-y-auto">
                    <ul className="space-y-1">
                        {visibleNav.map((item) => {
                            const isActive = getActiveItem() === item.id;
                            const Icon = item.icon;
                            return (
                                <li key={item.id}>
                                    <Link
                                        href={item.href}
                                        className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all ${isActive
                                            ? 'bg-white/20 text-white shadow-lg'
                                            : 'text-white/70 hover:bg-white/10 hover:text-white'
                                            }`}
                                    >
                                        <Icon className="h-5 w-5 flex-shrink-0" />
                                        <span className="flex-1 text-sm">{item.label}</span>
                                        {item.badge && (
                                            <span className="text-[10px] bg-white/20 px-1.5 py-0.5 rounded">
                                                {item.badge}
                                            </span>
                                        )}
                                    </Link>
                                </li>
                            );
                        })}
                    </ul>
                </nav>

                {/* Mode Switcher */}
                <div className="px-3 pb-2 border-b border-white/10 mb-0">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-white/30 px-3 mb-2">Switch Mode</p>
                    <Link
                        href="/"
                        className="flex items-center gap-3 px-3 py-2 rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-colors text-sm"
                    >
                        <Home className="h-4 w-4" />
                        <span>Exit to Site</span>
                    </Link>
                    {userRole === 'SUPER_ADMIN' && (
                        <Link
                            href="/super-admin"
                            className="flex items-center gap-3 px-3 py-2 rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-colors text-sm"
                        >
                            <Shield className="h-4 w-4" />
                            <span>Admin Panel</span>
                        </Link>
                    )}
                </div>

                {/* User Info + Logout */}
                <div className="p-4">
                    <div className="flex items-center gap-3 mb-3">
                        <div className="h-9 w-9 rounded-full bg-white/20 flex items-center justify-center text-white text-sm font-medium">
                            {managerName.slice(0, 2).toUpperCase()}
                        </div>
                        <div className="flex-1 min-w-0">
                            <p className="text-sm text-white truncate">{managerName}</p>
                            <p className="text-xs text-white/50 truncate">Manager</p>
                        </div>
                    </div>
                    <button
                        onClick={handleLogout}
                        className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-colors text-sm"
                    >
                        <LogOut className="h-5 w-5" />
                        <span>Logout</span>
                    </button>
                </div>
            </aside>

            {/* Mobile overlay */}
            {mobileMenuOpen && (
                <div className="fixed inset-0 bg-black/50 z-40 lg:hidden" onClick={() => setMobileMenuOpen(false)} />
            )}

            {/* Sidebar — Mobile */}
            <aside
                className={`fixed inset-y-0 left-0 z-50 w-64 transform transition-transform duration-300 lg:hidden ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
                    }`}
                style={{ backgroundColor: '#4b2192' }}
            >
                <div className="h-16 flex items-center justify-between px-6 border-b border-white/10">
                    <DocnowLogo
                        href="/manager/dashboard"
                        width={132}
                        height={32}
                        panel
                        imageClassName="max-h-8 w-auto"
                    />
                    <button onClick={() => setMobileMenuOpen(false)} className="text-white p-1 rounded hover:bg-white/10">
                        <X className="h-6 w-6" />
                    </button>
                </div>
                <nav className="flex-1 px-3 py-4 overflow-y-auto">
                    <ul className="space-y-1">
                        {visibleNav.map((item) => {
                            const isActive = getActiveItem() === item.id;
                            const Icon = item.icon;
                            return (
                                <li key={item.id}>
                                    <Link
                                        href={item.href}
                                        onClick={() => setMobileMenuOpen(false)}
                                        className={`flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all ${isActive
                                            ? 'bg-white/20 text-white shadow-lg'
                                            : 'text-white/70 hover:bg-white/10 hover:text-white'
                                            }`}
                                    >
                                        <Icon className="h-5 w-5 flex-shrink-0" />
                                        <span className="flex-1 text-sm">{item.label}</span>
                                        {item.badge && (
                                            <span className="text-[10px] bg-white/20 px-1.5 py-0.5 rounded">{item.badge}</span>
                                        )}
                                    </Link>
                                </li>
                            );
                        })}
                    </ul>
                </nav>

                {/* Mobile Mode Switcher */}
                <div className="px-3 py-3 border-t border-white/10">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-white/30 px-3 mb-2">Switch Mode</p>
                    <Link
                        href="/"
                        onClick={() => setMobileMenuOpen(false)}
                        className="flex items-center gap-3 px-3 py-2 rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-colors text-sm"
                    >
                        <Home className="h-4 w-4" />
                        <span>Exit to Site</span>
                    </Link>
                    {userRole === 'SUPER_ADMIN' && (
                        <Link
                            href="/super-admin"
                            onClick={() => setMobileMenuOpen(false)}
                            className="flex items-center gap-3 px-3 py-2 rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-colors text-sm"
                        >
                            <Shield className="h-4 w-4" />
                            <span>Admin Panel</span>
                        </Link>
                    )}
                </div>

                {/* Mobile Logout */}
                <div className="px-3 pb-4">
                    <button
                        onClick={() => {
                            setMobileMenuOpen(false);
                            handleLogout();
                        }}
                        className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-colors text-sm"
                    >
                        <LogOut className="h-5 w-5" />
                        <span>Logout</span>
                    </button>
                </div>
            </aside>

            {/* Main Content */}
            <div className="flex-1 flex flex-col overflow-hidden">
                {/* Top header */}
                <header className="h-16 bg-white border-b border-gray-200 flex-shrink-0 px-4 sm:px-6 lg:px-8 flex items-center justify-between">
                    <button onClick={() => setMobileMenuOpen(true)} className="lg:hidden p-2 hover:bg-gray-100 rounded-lg">
                        <Menu className="h-6 w-6" />
                    </button>
                    <div className="hidden lg:block" />
                    <div className="flex items-center gap-3">
                        <div
                            className="h-9 w-9 rounded-full flex items-center justify-center text-white text-sm font-medium"
                            style={{ backgroundColor: '#4b2192' }}
                        >
                            {managerName.slice(0, 2).toUpperCase()}
                        </div>
                    </div>
                </header>

                {/* Page content */}
                <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
                    {children}
                </main>
            </div>
        </div>
    );
}
