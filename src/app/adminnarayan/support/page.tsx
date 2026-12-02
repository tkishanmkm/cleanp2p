'use client';

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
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
import { MoreHorizontal, Loader2 } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { SupportTicket } from '@/lib/types';
import { updateSupportTicketStatus } from '@/lib/admin';
import { useToast } from '@/hooks/use-toast';
import { toDate } from '@/lib/utils';
import { useAdminStatus } from '@/hooks/use-admin-status';
import { useState, useEffect } from 'react';
import { Textarea } from '@/components/ui/textarea';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { supabase } from '@/lib/supabase/client';
import { LocalizedText } from '@/components/i18n/localized-text';
import { useI18n, useAppLanguage } from '@/context/i18n-context';

const replySchema = z.object({
  note: z.string().min(10, 'Reply must be at least 10 characters long.'),
});
type ReplyFormValues = z.infer<typeof replySchema>;

export default function AdminSupportPage() {
  const appLocaleForFormatting = useAppLanguage();
  const { toast } = useToast();
  const { t } = useI18n();
  const { isAdmin, isLoading: isAdminLoading } = useAdminStatus();
  const [tickets, setTickets] = useState<SupportTicket[] | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedTicket, setSelectedTicket] = useState<SupportTicket | null>(null);
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const [isReplyOpen, setIsReplyOpen] = useState(false);

  const replyForm = useForm<ReplyFormValues>({
    resolver: zodResolver(replySchema),
  });

  useEffect(() => {
    if (isAdminLoading) return;
    if (!isAdmin) {
      setIsLoading(false);
      return;
    }

    const fetchTickets = async () => {
      setIsLoading(true);
      try {
        const { data, error } = await supabase
          .from('support_tickets')
          .select('*')
          .order('created_at', { ascending: false });

        if (error) throw error;

        const mapped: SupportTicket[] = (data || []).map((t: any) => ({
          id: t.id,
          userId: t.user_id || t.userId,
          email: t.email || '',
          message: t.message || '',
          status: t.status || 'Open',
          resolutionNote: t.resolution_note || t.resolutionNote,
          createdAt: t.created_at || t.createdAt || new Date().toISOString(),
        }));

        setTickets(mapped);
      } catch (error) {
        console.error('Error fetching support tickets:', error);
        toast({ variant: 'destructive', title: t('adminNotifications.ticketFetchFailed'), description: t('adminNotifications.ticketFetchFailed') });
      } finally {
        setIsLoading(false);
      }
    };

    fetchTickets();
  }, [isAdmin, isAdminLoading, toast, t]);

  const handleStatusChange = async (ticketId: string, status: SupportTicket['status']) => {
    try {
      await updateSupportTicketStatus(null, ticketId, status);
      toast({ title: t('adminNotifications.ticketUpdated'), description: t('adminNotifications.ticketStatusSet') });
      setTickets((currentTickets) =>
        currentTickets?.map((t) => (t.id === ticketId ? { ...t, status } : t)) || null
      );
    } catch (e: any) {
      toast({ variant: 'destructive', title: t('adminNotifications.ticketUpdateFailed'), description: e.message || t('adminNotifications.ticketUpdateFailed') });
    }
  };

  const handleOpenReplyDialog = (ticket: SupportTicket) => {
    setSelectedTicket(ticket);
    setIsReplyOpen(true);
  };

  const handleReplySubmit = async (values: ReplyFormValues) => {
    if (!selectedTicket) return;
    try {
      await updateSupportTicketStatus(null, selectedTicket.id, 'Closed', values.note);
      toast({ title: t('adminNotifications.ticketClosed'), description: t('adminNotifications.ticketReplyClosed') });
      setTickets((currentTickets) =>
        currentTickets?.map((t) =>
          t.id === selectedTicket.id ? { ...t, status: 'Closed', resolutionNote: values.note } : t
        ) || null
      );
      setIsReplyOpen(false);
      replyForm.reset();
    } catch (e: any) {
      toast({ variant: 'destructive', title: t('adminNotifications.ticketReplyFailed'), description: e.message || t('adminNotifications.ticketReplyFailed') });
    }
  };

  const handleViewDetails = (ticket: SupportTicket) => {
    setSelectedTicket(ticket);
    setIsDetailsOpen(true);
  };

  return (
    <>
      <div className="flex items-center">
        <h1 className="text-lg font-semibold md:text-2xl">{<LocalizedText value={"Support Requests"} />}</h1>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{<LocalizedText value={"Manage Support Tickets"} />}</CardTitle>
          <CardDescription>{<LocalizedText value={"View and respond to user-submitted support requests."} />}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{<LocalizedText value={"Email"} />}</TableHead>
                  <TableHead>{<LocalizedText value={"Username / User ID"} />}</TableHead>
                  <TableHead>{<LocalizedText value={"Status"} />}</TableHead>
                  <TableHead>{<LocalizedText value={"Submitted At"} />}</TableHead>
                  <TableHead>
                    <span className="sr-only">{<LocalizedText value={"Actions"} />}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading && (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center">
                      {<LocalizedText value={"\r\n                      Loading tickets...\r\n                    "} />}</TableCell>
                  </TableRow>
                )}
                {!isLoading && tickets && tickets.length > 0 ? (
                  tickets.map((ticket) => (
                    <TableRow key={ticket.id} onClick={() => handleViewDetails(ticket)} className="cursor-pointer">
                      <TableCell className="font-medium">{ticket.email}</TableCell>
                      <TableCell className="font-medium">{ticket.userId || 'N/A'}</TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            ticket.status === 'Open'
                              ? 'destructive'
                              : ticket.status === 'In Progress'
                              ? 'default'
                              : 'outline'
                          }
                        >
                          {ticket.status}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {toDate(ticket.createdAt)?.toLocaleString(appLocaleForFormatting, {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        }) ?? 'N/A'}
                      </TableCell>
                      <TableCell>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              aria-haspopup="true"
                              size="icon"
                              variant="ghost"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <MoreHorizontal className="h-4 w-4" />
                              <span className="sr-only">{<LocalizedText value={"Toggle menu"} />}</span>
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuLabel>{<LocalizedText value={"Actions"} />}</DropdownMenuLabel>
                            <DropdownMenuItem
                              onClick={(e) => {
                                e.stopPropagation();
                                handleViewDetails(ticket);
                              }}
                            >
                              {<LocalizedText value={"View Details"} />}</DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={(e) => {
                                e.stopPropagation();
                                handleStatusChange(ticket.id, 'In Progress');
                              }}
                            >
                              {<LocalizedText value={"\r\n                              Mark as In Progress\r\n                            "} />}</DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenReplyDialog(ticket);
                              }}
                            >
                              {<LocalizedText value={"\r\n                              Reply & Close\r\n                            "} />}</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center h-24">
                      {<LocalizedText value={"\r\n                      No support tickets found.\r\n                    "} />}</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          <div className="grid gap-4 md:hidden">
            {isLoading && <p className="text-center text-sm text-muted-foreground py-4">{<LocalizedText value={"Loading tickets..."} />}</p>}
            {!isLoading &&
              tickets?.map((ticket) => (
                <Card key={ticket.id} onClick={() => handleViewDetails(ticket)}>
                  <CardHeader>
                    <div className="flex justify-between items-start">
                      <CardTitle className="text-base">{ticket.email}</CardTitle>
                      <Badge
                        variant={
                          ticket.status === 'Open'
                            ? 'destructive'
                            : ticket.status === 'In Progress'
                            ? 'default'
                            : 'outline'
                        }
                      >
                        {ticket.status}
                      </Badge>
                    </div>
                    <CardDescription>
                      {toDate(ticket.createdAt)?.toLocaleString(appLocaleForFormatting, {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      }) ?? 'N/A'}
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <p className="text-sm text-muted-foreground line-clamp-3">{ticket.message}</p>
                  </CardContent>
                </Card>
              ))}
            {!isLoading && !tickets?.length && (
              <p className="text-center text-sm text-muted-foreground py-8">{<LocalizedText value={"No tickets found."} />}</p>
            )}
          </div>
        </CardContent>
      </Card>
      <Dialog open={isDetailsOpen} onOpenChange={setIsDetailsOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{<LocalizedText value={"Support Ticket Details"} />}</DialogTitle>
            {selectedTicket && (
              <DialogDescription>
                {<LocalizedText value="From:" after=" " />}{selectedTicket.email} {<LocalizedText value={" | User: "} />}{selectedTicket.userId || 'N/A'} {<LocalizedText value={" | Submitted:"} />}{' '}
                {toDate(selectedTicket.createdAt)?.toLocaleString(appLocaleForFormatting, {
                  dateStyle: 'short',
                  timeStyle: 'short',
                })}
              </DialogDescription>
            )}
          </DialogHeader>
          {selectedTicket && (
            <div className="space-y-4 py-4">
              <h4 className="font-medium">{<LocalizedText value={"Message:"} />}</h4>
              <p className="text-sm p-4 bg-muted rounded-md text-muted-foreground whitespace-pre-wrap">
                {selectedTicket.message}
              </p>
              {selectedTicket.resolutionNote && (
                <div>
                  <h4 className="font-medium">{<LocalizedText value={"Admin Reply:"} />}</h4>
                  <p className="text-sm p-4 bg-green-100 dark:bg-green-900/30 rounded-md whitespace-pre-wrap">
                    {selectedTicket.resolutionNote}
                  </p>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={isReplyOpen} onOpenChange={setIsReplyOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{<LocalizedText value={"Reply & Close Ticket"} />}</DialogTitle>
            <DialogDescription>{<LocalizedText value={"Your reply will be saved and the ticket will be marked as closed."} />}</DialogDescription>
          </DialogHeader>
          <Form {...replyForm}>
            <form onSubmit={replyForm.handleSubmit(handleReplySubmit)} className="space-y-4">
              <FormField
                control={replyForm.control}
                name="note"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{<LocalizedText value={"Your Reply"} />}</FormLabel>
                    <FormControl>
                      <Textarea
                        placeholder="Explain the resolution to the user..."
                        {...field}
                        className="min-h-[120px]"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <Button type="submit" disabled={replyForm.formState.isSubmitting} className="w-full">
                {replyForm.formState.isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {<LocalizedText value={"\r\n                Send Reply and Close\r\n              "} />}</Button>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
    </>
  );
}
