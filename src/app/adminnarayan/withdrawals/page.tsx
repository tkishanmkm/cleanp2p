'use client';

import { useState, useEffect, useMemo } from 'react';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CardFooter,
} from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MoreHorizontal, Check, X, Search, Copy } from 'lucide-react';
import type { Withdrawal } from '@/lib/types';
import { useToast } from '@/hooks/use-toast';

import { supabase } from '@/lib/supabase/client';
import { formatUtcDateTime } from '@/lib/date-utils';
import { useAuth } from '@/components/providers/auth-provider';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { cn, toDate } from '@/lib/utils';
import { useAdminStatus } from '@/hooks/use-admin-status';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LocalizedText } from '@/components/i18n/localized-text';
import { useI18n } from '@/context/i18n-context';

const statusColors: Record<string, string> = {
  pending: 'border-yellow-500/50 text-yellow-600 bg-yellow-50',
  pending_approval: 'border-amber-500/80 text-amber-700 bg-amber-50 font-semibold',
  PENDING_APPROVAL: 'border-amber-500/80 text-amber-700 bg-amber-50 font-semibold',
  queued: 'border-blue-500/50 text-blue-600 bg-blue-50',
  processing: 'border-blue-500/50 text-blue-600 bg-blue-50',
  approved: 'border-green-500/50 text-green-600 bg-green-50',
  completed: 'border-emerald-500/50 text-emerald-600 bg-emerald-50',
  declined: 'border-red-500/50 text-red-600 bg-red-50',
  failed: 'border-red-500/50 text-red-600 bg-red-50',
  cancelled: 'border-gray-500/50 text-gray-600 bg-gray-50',
};

function WithdrawalsTable({
  withdrawals,
  isLoading,
  onApprove,
  onDecline,
  onRowClick,
}: {
  withdrawals: Withdrawal[] | null;
  isLoading: boolean;
  onApprove: (w: Withdrawal) => void;
  onDecline: (w: Withdrawal) => void;
  onRowClick: (w: Withdrawal) => void;
}) {
  return (
    <>
      <div className="hidden md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{<LocalizedText value={"User"} />}</TableHead>
              <TableHead>{<LocalizedText value={"Asset"} />}</TableHead>
              <TableHead>{<LocalizedText value={"Amount"} />}</TableHead>
              <TableHead>{<LocalizedText value={"Address"} />}</TableHead>
              <TableHead>{<LocalizedText value={"Date"} />}</TableHead>
              <TableHead>{<LocalizedText value={"Status"} />}</TableHead>
              <TableHead className="text-right">{<LocalizedText value={"Actions"} />}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableRow>
                <TableCell colSpan={7} className="text-center">
                  {<LocalizedText value={"\r\n                  Loading withdrawals...\r\n                "} />}</TableCell>
              </TableRow>
            )}
            {!isLoading &&
              withdrawals?.map((w) => (
                <TableRow key={w.id} onClick={() => onRowClick(w)} className="cursor-pointer">
                  <TableCell className="font-medium">{w.userDisplayName}</TableCell>
                  <TableCell>{w.crypto}</TableCell>
                  <TableCell>{w.amount.toFixed(8)}</TableCell>
                  <TableCell className="font-mono text-xs max-w-[150px] truncate">{w.address}</TableCell>
                  <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                    {formatUtcDateTime(w.createdAt)}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className={cn('capitalize', statusColors[w.status])}>
                      {w.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                    {w.status === 'pending' && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon">
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuLabel>{<LocalizedText value={"Actions"} />}</DropdownMenuLabel>
                          <DropdownMenuItem onClick={() => onApprove(w)}>
                            <Check className="mr-2 h-4 w-4 text-green-600" />
                            <span>{<LocalizedText value={"Approve"} />}</span>
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => onDecline(w)} className="text-destructive">
                            <X className="mr-2 h-4 w-4" />
                            <span>{<LocalizedText value={"Decline"} />}</span>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            {!isLoading && !withdrawals?.length && (
              <TableRow>
                <TableCell colSpan={7} className="h-24 text-center">
                  {<LocalizedText value={"\r\n                  No withdrawals found.\r\n                "} />}</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <div className="grid gap-4 md:hidden">
        {isLoading && <p className="text-center text-sm text-muted-foreground py-4">{<LocalizedText value={"Loading withdrawals..."} />}</p>}
        {!isLoading &&
          withdrawals?.map((w) => (
            <Card key={w.id} onClick={() => onRowClick(w)}>
              <CardHeader>
                <div className="flex justify-between items-start">
                  <div>
                    <CardTitle className="text-base">{w.userDisplayName}</CardTitle>
                    <CardDescription>
                      {formatUtcDateTime(w.createdAt)}
                    </CardDescription>
                  </div>
                  <Badge variant="outline" className={cn('capitalize', statusColors[w.status])}>
                    {w.status}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="text-sm space-y-2">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{<LocalizedText value={"Amount"} />}</span>
                  <span className="font-medium">
                    {w.amount.toFixed(8)} {w.crypto}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground">{<LocalizedText value={"Address"} />}</span>
                  <span className="font-mono text-xs max-w-[200px] truncate">{w.address}</span>
                </div>
              </CardContent>
              {w.status === 'pending' && (
                <CardFooter className="flex justify-end gap-2 border-t pt-4" onClick={(e) => e.stopPropagation()}>
                  <Button variant="outline" size="sm" onClick={() => onDecline(w)}>
                    <X className="mr-2 h-4 w-4 text-destructive" /> {<LocalizedText value={" Decline\r\n                  "} />}</Button>
                  <Button size="sm" onClick={() => onApprove(w)}>
                    <Check className="mr-2 h-4 w-4" /> {<LocalizedText value={" Approve\r\n                  "} />}</Button>
                </CardFooter>
              )}
            </Card>
          ))}
        {!isLoading && !withdrawals?.length && (
          <p className="text-center text-sm text-muted-foreground py-8">{<LocalizedText value={"No withdrawals found."} />}</p>
        )}
      </div>
    </>
  );
}

export default function AdminWithdrawalsPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const { t } = useI18n();
  const { isAdmin, isLoading: isAdminLoading } = useAdminStatus();

  const [allWithdrawals, setAllWithdrawals] = useState<Withdrawal[] | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');

  const [selectedWithdrawal, setSelectedWithdrawal] = useState<Withdrawal | null>(null);
  const [isApproveAlertOpen, setIsApproveAlertOpen] = useState(false);
  const [isDeclineAlertOpen, setIsDeclineAlertOpen] = useState(false);
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);

  useEffect(() => {
    if (isAdminLoading) return;
    if (!isAdmin) {
      setIsLoading(false);
      return;
    }

    const fetchWithdrawals = async () => {
      setIsLoading(true);
      try {
        const { data, error } = await supabase
          .from('withdrawals')
          .select('*')
          .order('created_at', { ascending: false });

        if (error) throw error;

        const withdrawalsData: Withdrawal[] = (data || []).map((doc: any) => ({
          id: doc.id,
          userId: doc.user_id || doc.userId,
          userDisplayName: doc.user_display_name || doc.userDisplayName || 'User',
          crypto: doc.crypto || 'USDT',
          amount: Number(doc.amount || 0),
          address: doc.address || '',
          chain: doc.chain || 'TRC20',
          status: doc.status || 'pending',
          createdAt: doc.created_at || doc.createdAt || new Date().toISOString(),
          adminId: doc.admin_id || doc.adminId,
        }));

        setAllWithdrawals(withdrawalsData);
      } catch (error) {
        console.error('Error fetching withdrawals:', error);
        toast({ variant: 'destructive', title: t('adminNotifications.withdrawalsFetchFailed'), description: t('adminNotifications.withdrawalsFetchFailed') });
      } finally {
        setIsLoading(false);
      }
    };

    fetchWithdrawals();
  }, [isAdmin, isAdminLoading, toast, t]);

  const filteredWithdrawals = useMemo(() => {
    if (!allWithdrawals) return null;
    if (!searchTerm.trim()) return allWithdrawals;

    const lowercasedFilter = searchTerm.toLowerCase();

    return allWithdrawals.filter((w) => {
      return (
        w.userDisplayName.toLowerCase().includes(lowercasedFilter) ||
        w.id.toLowerCase().includes(lowercasedFilter) ||
        w.address.toLowerCase().includes(lowercasedFilter) ||
        w.amount.toString().includes(lowercasedFilter) ||
        formatUtcDateTime(w.createdAt).toLowerCase().includes(lowercasedFilter)
      );
    });
  }, [allWithdrawals, searchTerm]);

  const pendingWithdrawals = useMemo(() => {
    return (
      filteredWithdrawals?.filter(
        (w) =>
          w.status === 'pending' ||
          w.status === 'pending_approval' ||
          w.status === 'PENDING_APPROVAL' ||
          w.status === 'queued'
      ) || null
    );
  }, [filteredWithdrawals]);

  const handleApprove = async () => {
    if (!selectedWithdrawal) return;
    try {
      let token = '';
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        token = sessionData.session?.access_token || '';
      } catch (err) {
        console.warn('Could not retrieve Supabase session token:', err);
      }

      const res = await fetch('/api/admin/withdrawals/approve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ withdrawalId: selectedWithdrawal.id }),
      });

      const resData = await res.json().catch(() => ({}));
      if (!res.ok || !resData.success) {
        throw new Error(resData.error || 'Failed to approve withdrawal.');
      }

      toast({
        title: 'Withdrawal Approved',
        description: `Withdrawal for ${selectedWithdrawal.userDisplayName} (${selectedWithdrawal.amount} ${selectedWithdrawal.crypto}) has been approved.`,
      });

      setAllWithdrawals(
        (withdrawals) =>
          withdrawals?.map((w) => (w.id === selectedWithdrawal.id ? { ...w, status: 'approved' } : w)) || null
      );
    } catch (e: any) {
      toast({
        variant: 'destructive',
        title: 'Approval Failed',
        description: e.message || 'Failed to approve withdrawal.',
      });
    }
    setIsApproveAlertOpen(false);
    setSelectedWithdrawal(null);
  };

  const handleDecline = async () => {
    if (!selectedWithdrawal || !user) return;
    try {
      let token = '';
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        token = sessionData.session?.access_token || '';
      } catch (err) {
        console.warn('Could not retrieve Supabase session token:', err);
      }

      const res = await fetch('/api/admin/withdrawals/review', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          withdrawalId: selectedWithdrawal.id,
          action: 'REJECT',
          rejectionReason: 'Rejected by administrator during security review.',
        }),
      });

      const resData = await res.json().catch(() => ({}));
      if (!res.ok || !resData.success) {
        throw new Error(resData.error || 'Failed to decline withdrawal.');
      }

      toast({
        title: 'Withdrawal Declined',
        description: `Funds have been safely returned to user ${selectedWithdrawal.userDisplayName}.`,
      });
      setAllWithdrawals(
        (withdrawals) =>
          withdrawals?.map((w) => (w.id === selectedWithdrawal.id ? { ...w, status: 'declined' } : w)) || null
      );
    } catch (e: any) {
      toast({ variant: 'destructive', title: t('adminNotifications.withdrawalDeclineFailed'), description: e.message || t('adminNotifications.withdrawalDeclineFailed') });
    }
    setIsDeclineAlertOpen(false);
    setSelectedWithdrawal(null);
  };

  const openApproveDialog = (withdrawal: Withdrawal) => {
    setSelectedWithdrawal(withdrawal);
    setIsApproveAlertOpen(true);
  };

  const openDeclineDialog = (withdrawal: Withdrawal) => {
    setSelectedWithdrawal(withdrawal);
    setIsDeclineAlertOpen(true);
  };

  const handleRowClick = (withdrawal: Withdrawal) => {
    setSelectedWithdrawal(withdrawal);
    setIsDetailsOpen(true);
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    toast({ title: t('adminNotifications.copiedToClipboard') });
  };

  return (
    <>
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold md:text-2xl">{<LocalizedText value={"Withdrawal Requests"} />}</h1>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{<LocalizedText value={"Manage Withdrawals"} />}</CardTitle>
          <CardDescription>{<LocalizedText value={"Review, approve, or decline user withdrawal requests."} />}</CardDescription>
          <div className="relative mt-4">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search by User ID, amount, address, ID, or date..."
              className="pl-10"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue="pending">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="pending">{<LocalizedText value={"Pending"} />}</TabsTrigger>
              <TabsTrigger value="all">{<LocalizedText value={"All Withdrawals"} />}</TabsTrigger>
            </TabsList>
            <TabsContent value="pending" className="mt-4">
              <WithdrawalsTable
                withdrawals={pendingWithdrawals}
                isLoading={isLoading || isAdminLoading}
                onApprove={openApproveDialog}
                onDecline={openDeclineDialog}
                onRowClick={handleRowClick}
              />
            </TabsContent>
            <TabsContent value="all" className="mt-4">
              <WithdrawalsTable
                withdrawals={filteredWithdrawals}
                isLoading={isLoading || isAdminLoading}
                onApprove={openApproveDialog}
                onDecline={openDeclineDialog}
                onRowClick={handleRowClick}
              />
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      <AlertDialog open={isApproveAlertOpen} onOpenChange={setIsApproveAlertOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{<LocalizedText value={"Approve Withdrawal?"} />}</AlertDialogTitle>
            <AlertDialogDescription>
              {<LocalizedText value={"\r\n              This will mark the withdrawal as complete and debit the locked funds from the user's wallet. This action\r\n              cannot be undone.\r\n            "} />}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{<LocalizedText value={"Cancel"} />}</AlertDialogCancel>
            <AlertDialogAction onClick={handleApprove}>{<LocalizedText value={"Confirm & Approve"} />}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={isDeclineAlertOpen} onOpenChange={setIsDeclineAlertOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{<LocalizedText value={"Decline Withdrawal?"} />}</AlertDialogTitle>
            <AlertDialogDescription>
              {<LocalizedText value={"\r\n              This will cancel the request and return the locked funds to the user's available balance. This action cannot\r\n              be undone.\r\n            "} />}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{<LocalizedText value={"Cancel"} />}</AlertDialogCancel>
            <AlertDialogAction onClick={handleDecline} className="bg-destructive hover:bg-destructive/90">
              {<LocalizedText value={"\r\n              Confirm & Decline\r\n            "} />}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog open={isDetailsOpen} onOpenChange={setIsDetailsOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{<LocalizedText value={"Withdrawal Details"} />}</DialogTitle>
            <DialogDescription>{<LocalizedText value={"Full details for the transaction."} />}</DialogDescription>
          </DialogHeader>
          {selectedWithdrawal && (
            <div className="space-y-4 py-4 text-sm">
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">{<LocalizedText value={"Withdrawal ID"} />}</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs">{selectedWithdrawal.id}</span>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-6 w-6"
                    onClick={() => copyToClipboard(selectedWithdrawal.id!)}
                  >
                    <Copy className="h-3 w-3" />
                  </Button>
                </div>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">{<LocalizedText value={"User"} />}</span>
                <span className="font-medium">{selectedWithdrawal.userDisplayName}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">{<LocalizedText value={"Status"} />}</span>
                <Badge variant="outline" className={cn('capitalize', statusColors[selectedWithdrawal.status])}>
                  {selectedWithdrawal.status}
                </Badge>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">{<LocalizedText value={"Amount"} />}</span>
                <span className="font-medium">
                  {selectedWithdrawal.amount.toFixed(8)} {selectedWithdrawal.crypto}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">{<LocalizedText value={"Chain"} />}</span>
                <span className="font-medium">{selectedWithdrawal.chain}</span>
              </div>
              <div className="flex justify-between items-start gap-4">
                <span className="text-muted-foreground flex-shrink-0">{<LocalizedText value={"Address"} />}</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs break-all text-right">{selectedWithdrawal.address}</span>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-6 w-6"
                    onClick={() => copyToClipboard(selectedWithdrawal.address)}
                  >
                    <Copy className="h-3 w-3" />
                  </Button>
                </div>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">{<LocalizedText value={"Date Requested (UTC)"} />}</span>
                <span className="font-medium">
                  {formatUtcDateTime(selectedWithdrawal.createdAt)}
                </span>
              </div>
              {selectedWithdrawal.adminId && (
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground">{<LocalizedText value={"Processed by Admin"} />}</span>
                  <span className="font-mono text-xs">{selectedWithdrawal.adminId}</span>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
