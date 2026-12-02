'use client';

import { useState, useMemo, useEffect, useCallback } from 'react';
import type { User } from '@/lib/types';
import { useToast } from '@/hooks/use-toast';
import { blockUser, unblockUser } from '@/lib/users';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { DefaultAvatar } from '@/components/icons';
import { Loader2, UserX, XCircle } from 'lucide-react';
import { Skeleton } from '../ui/skeleton';
import { BLOCK_LIMIT } from '@/lib/constants';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { ScrollArea } from '../ui/scroll-area';
import { useAuth } from '@/components/providers/auth-provider';
import { LocalizedText } from '@/components/i18n/localized-text';

type BlockedUserDisplay = Pick<User, 'id' | 'userId' | 'username' | 'photoURL' | 'isAdminAccount'>;

export function BlockedUsersManagement({ user: currentUserData }: { user: User }) {
  const { user: authUser } = useAuth();
  const { toast } = useToast();
  const [usernameToBlock, setUsernameToBlock] = useState('');
  const [isBlocking, setIsBlocking] = useState(false);

  const [searchResults, setSearchResults] = useState<BlockedUserDisplay[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const [blockedUsers, setBlockedUsers] = useState<BlockedUserDisplay[]>([]);
  const [areBlockedUsersLoading, setAreBlockedUsersLoading] = useState(true);

  const blockedUserIds = currentUserData?.blockedUsers || [];

  const blockedUserIdsKey = useMemo(() => {
    const list = currentUserData?.blockedUsers || [];
    return Array.isArray(list) ? list.join(',') : '';
  }, [currentUserData?.blockedUsers]);

  const fetchBlockedUsers = useCallback(async () => {
    const ids = blockedUserIdsKey ? blockedUserIdsKey.split(',').filter(Boolean) : [];
    if (ids.length === 0) {
      setBlockedUsers([]);
      setAreBlockedUsersLoading(false);
      return;
    }

    try {
      const response = await fetch('/api/user/block-status?mode=list', { cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error || 'Unable to load blocked users');

      const mapped: BlockedUserDisplay[] = (Array.isArray(payload?.users) ? payload.users : []).map((u: any) => ({
        id: u.id,
        userId: u.username || u.id,
        username: u.username,
        photoURL: u.photo_url,
        isAdminAccount: u.is_admin_account,
      }));

      setBlockedUsers(mapped);
    } catch (err) {
      console.error('Error fetching blocked users:', err);
    } finally {
      setAreBlockedUsersLoading(false);
    }
  }, [blockedUserIdsKey]);

  useEffect(() => {
    fetchBlockedUsers();
  }, [fetchBlockedUsers]);

  const authUserId = authUser?.uid;

  useEffect(() => {
    if (!usernameToBlock || usernameToBlock.length < 2) {
      setSearchResults([]);
      return;
    }

    setIsSearching(true);
    const timeout = setTimeout(async () => {
      if (!authUserId) return;
      try {
        const response = await fetch(`/api/user/block-status?mode=search&q=${encodeURIComponent(usernameToBlock)}`, { cache: 'no-store' });
        const payload = await response.json();
        if (response.ok && Array.isArray(payload?.users)) {
          const users: BlockedUserDisplay[] = payload.users.map((u: any) => ({
            id: u.id,
            userId: u.username || u.id,
            username: u.username,
            photoURL: u.photo_url,
            isAdminAccount: u.is_admin_account,
          }));
          setSearchResults(users);
        }
      } catch (err) {
        console.error(err);
      } finally {
        setIsSearching(false);
      }
    }, 500);

    return () => clearTimeout(timeout);
  }, [usernameToBlock, authUserId, currentUserData?.blockedUsers]);

  const handleBlockUser = async () => {
    if (!authUser || !usernameToBlock) return;
    if (usernameToBlock === (currentUserData?.userId || currentUserData?.username)) {
      toast({ variant: 'destructive', title: 'Error', description: 'You cannot block yourself.' });
      return;
    }
    if (blockedUserIds.length >= BLOCK_LIMIT) {
      toast({
        variant: 'destructive',
        title: 'Block Limit Reached',
        description: `You can only block up to ${BLOCK_LIMIT} users.`,
      });
      return;
    }
    setIsBlocking(true);
    try {
      await blockUser(null, authUser.uid, usernameToBlock);
      toast({ title: 'User Blocked', description: `${usernameToBlock} has been added to your block list.` });
      setUsernameToBlock('');
      setSearchResults([]);
      await fetchBlockedUsers();
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Error', description: e.message });
    } finally {
      setIsBlocking(false);
    }
  };

  const handleUnblockUser = async (targetUserId: string) => {
    if (!authUser) return;
    try {
      await unblockUser(null, authUser.uid, targetUserId);
      toast({ title: 'User Unblocked' });
      await fetchBlockedUsers();
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Error', description: e.message });
    }
  };

  const isLoading = areBlockedUsersLoading;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{<LocalizedText value={"Blocked Users"} />}</CardTitle>
        <CardDescription>
          {<LocalizedText value={"\r\n          Manage users you have blocked. They will not be able to trade with you, and you will not see their ads.\r\n        "} />}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div>
          <h3 className="text-sm font-medium mb-2">{<LocalizedText value={"Block a User"} />}</h3>
          <div className="flex gap-2">
            <Input
              placeholder="Enter user ID to block"
              value={usernameToBlock}
              onChange={(e) => {
                setUsernameToBlock(e.target.value);
                if (e.target.value.length < 2) setSearchResults([]);
              }}
              autoComplete="off"
            />
            <Button onClick={handleBlockUser} disabled={isBlocking || !usernameToBlock}>
              {isBlocking ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserX className="h-4 w-4" />}
            </Button>
          </div>
          {searchResults.length > 0 && (
            <div className="border rounded-md max-h-48 overflow-y-auto mt-2">
              {isSearching ? (
                <div className="p-2 flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> {<LocalizedText value={" Searching...\r\n                "} />}</div>
              ) : (
                searchResults.map((user) => (
                  <div
                    key={user.id}
                    className="p-2 flex items-center gap-2 cursor-pointer hover:bg-muted"
                    onClick={() => {
                      setUsernameToBlock(user.userId || user.username || '');
                      setSearchResults([]);
                    }}
                  >
                    <Avatar className="h-8 w-8">
                      {user.photoURL ? (
                        <AvatarImage src={user.photoURL} />
                      ) : (
                        <AvatarFallback>{(user.userId || 'U').slice(0, 2)}</AvatarFallback>
                      )}
                    </Avatar>
                    <span>{user.userId || user.username}</span>
                  </div>
                ))
              )}
            </div>
          )}
          <p className="text-xs text-muted-foreground mt-2">
            {<LocalizedText value={"\r\n            You have blocked "} />}{blockedUserIds.length} / {BLOCK_LIMIT} {<LocalizedText value={" users.\r\n          "} />}</p>
        </div>
        <div>
          <h3 className="text-sm font-medium mb-2">{<LocalizedText value={"Currently Blocked"} />}</h3>
          <div className="space-y-2 rounded-md border p-2 min-h-[80px]">
            {isLoading && <Skeleton className="h-12 w-full" />}
            {!isLoading && blockedUsers && blockedUsers.length > 0 ? (
              blockedUsers.slice(0, 3).map((blockedUser) => (
                <div
                  key={blockedUser.id}
                  className="flex items-center justify-between p-2 rounded-md hover:bg-muted/50"
                >
                  <div className="flex items-center gap-3">
                    <Avatar className="h-8 w-8">
                      {blockedUser.photoURL ? (
                        <AvatarImage src={blockedUser.photoURL} alt={blockedUser.userId} />
                      ) : (
                        <AvatarFallback>
                          <DefaultAvatar />
                        </AvatarFallback>
                      )}
                    </Avatar>
                    <span className="font-medium">{blockedUser.userId || blockedUser.username}</span>
                  </div>
                  <Button variant="ghost" size="icon" onClick={() => handleUnblockUser(blockedUser.id)}>
                    <XCircle className="h-4 w-4 text-destructive" />
                  </Button>
                </div>
              ))
            ) : (
              <p className="text-center text-sm text-muted-foreground py-4">{<LocalizedText value={"You haven&apos;t blocked any users."} />}</p>
            )}
            {blockedUsers && blockedUsers.length > 3 && (
              <Dialog>
                <DialogTrigger asChild>
                  <Button variant="secondary" className="w-full mt-2">
                    {<LocalizedText value={"\r\n                    View all "} />}{blockedUsers.length} {<LocalizedText value={" blocked users\r\n                  "} />}</Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>{<LocalizedText value={"All Blocked Users"} />}</DialogTitle>
                    <DialogDescription>{<LocalizedText value={"Unblock users to interact with them again."} />}</DialogDescription>
                  </DialogHeader>
                  <ScrollArea className="h-72 w-full rounded-md border">
                    <div className="p-2 space-y-1">
                      {blockedUsers.map((bu) => (
                        <div
                          key={bu.id}
                          className="flex items-center justify-between p-2 rounded-md hover:bg-muted/50"
                        >
                          <div className="flex items-center gap-3">
                            <Avatar className="h-8 w-8">
                              {bu.photoURL ? (
                                <AvatarImage src={bu.photoURL} alt={bu.userId} />
                              ) : (
                                <AvatarFallback>
                                  <DefaultAvatar />
                                </AvatarFallback>
                              )}
                            </Avatar>
                            <span className="font-medium">{bu.userId || bu.username}</span>
                          </div>
                          <Button variant="ghost" size="sm" onClick={() => handleUnblockUser(bu.id)}>
                            {<LocalizedText value={"Unblock"} />}</Button>
                        </div>
                      ))}
                    </div>
                  </ScrollArea>
                </DialogContent>
              </Dialog>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
