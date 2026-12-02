'use client';

import {
  Menu,
  LogOut,
  Settings,
  LifeBuoy,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { useAuth } from '@/components/providers/auth-provider';
import { AdminSidebar } from '@/components/admin/sidebar';
import { useToast } from '@/hooks/use-toast';
import { useRouter } from 'next/navigation';
import { LocalizedText } from '@/components/i18n/localized-text';
import { useI18n } from '@/context/i18n-context';

export function AdminHeader() {
  const { signOut } = useAuth();
  const router = useRouter();
  const { toast } = useToast();
  const { t } = useI18n();

  const handleLogout = async () => {
    try {
      await signOut();
      toast({ title: t('adminNotifications.adminLoggedOut'), description: t('adminNotifications.adminLogoutSuccess') });
      router.push('/adminnarayan/login');
    } catch {
      toast({ variant: 'destructive', title: t('adminNotifications.adminLogoutFailed'), description: t('adminNotifications.adminLogoutError') });
    }
  };

  return (
    <header className="flex h-14 items-center gap-4 border-b bg-muted/40 px-4 lg:h-[60px] lg:px-6">
      <Sheet>
        <SheetTrigger asChild>
          <Button
            variant="outline"
            size="icon"
            className="shrink-0 md:hidden"
          >
            <Menu className="h-5 w-5" />
            <span className="sr-only">{<LocalizedText value={"Toggle navigation menu"} />}</span>
          </Button>
        </SheetTrigger>
        <SheetContent side="left" className="flex flex-col p-0">
          <AdminSidebar />
        </SheetContent>
      </Sheet>

      <div className="w-full flex-1" />

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" size="icon" className="rounded-full">
            <Avatar className="h-8 w-8">
              <AvatarFallback>{<LocalizedText value={"AD"} />}</AvatarFallback>
            </Avatar>
            <span className="sr-only">{<LocalizedText value={"Toggle user menu"} />}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>{<LocalizedText value={"Admin Account"} />}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => router.push('/adminnarayan/settings/data')}>
            <Settings className="mr-2 h-4 w-4" />
            <span>{<LocalizedText value={"Settings"} />}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => router.push('/support')}>
            <LifeBuoy className="mr-2 h-4 w-4" />
            <span>{<LocalizedText value={"Support"} />}</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={handleLogout} className="text-destructive">
            <LogOut className="mr-2 h-4 w-4" />
            <span>{<LocalizedText value={"Logout"} />}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
