'use client';

import { useState } from 'react';
import { useToast } from '@/hooks/use-toast';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Loader2, AlertTriangle, DatabaseZap } from 'lucide-react';
import { Progress } from '@/components/ui/progress';
import { LocalizedText } from '@/components/i18n/localized-text';

export default function AssignWalletSetPage() {
  const { toast } = useToast();
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [logs, setLogs] = useState<string[]>([]);

  const handleAssignSet = async () => {
    setIsProcessing(true);
    setProgress(0);
    setLogs(['Starting integrity check...']);

    try {
      setLogs((prev) => [...prev, 'Checking profile wallet-index integrity against the active signup allocator...']);
      setProgress(35);

      const response = await fetch('/api/admin/wallet-index/assign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
      });
      const result = await response.json().catch(() => null);

      if (!response.ok || result?.success !== true) {
        throw new Error(result?.error || 'Wallet-index verification was rejected. No client-side update was attempted.');
      }

      const missingCount = Number(result.missingCount);
      const invalidCount = Number(result.invalidCount);
      const remainingCount = Number(result.remainingCount);
      if (!Number.isSafeInteger(missingCount) || missingCount < 0 ||
          !Number.isSafeInteger(invalidCount) || invalidCount < 0 ||
          !Number.isSafeInteger(remainingCount) || remainingCount < 0 ||
          remainingCount !== missingCount + invalidCount) {
        throw new Error('The server returned an invalid wallet-index integrity summary.');
      }

      setProgress(100);
      setLogs((prev) => [
        ...prev,
        `Profiles missing an index: ${missingCount}.`,
        `Profiles with invalid indexes: ${invalidCount}.`,
        `Total profiles requiring repair: ${remainingCount}.`,
      ]);

      if (result.complete === true && remainingCount === 0) {
        toast({
          title: 'Wallet Index Check Complete',
          description: 'No legacy profile requires backfill. New signups receive a monotonic index automatically.',
        });
      } else {
        toast({
          variant: 'destructive',
          title: 'Wallet Index Repair Required',
          description: `${remainingCount} profile(s) require index reconciliation. Do not provision addresses until the rows are repaired.`,
        });
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown wallet-index verification failure.';
      console.error('Wallet index verification failed:', error instanceof Error ? error.name : 'UnknownError');
      toast({ variant: 'destructive', title: 'Index Check Failed', description: message });
      setLogs((prev) => [...prev, 'ERROR: ' + message]);
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="grid gap-6">
      <div className="flex items-center">
        <h1 className="text-lg font-semibold md:text-2xl">{<LocalizedText value={"Wallet Index Integrity"} />}</h1>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{<LocalizedText value={"Verify Wallet Indexes"} />}</CardTitle>
          <CardDescription className="flex items-start gap-2 pt-2">
            <AlertTriangle className="h-5 w-5 flex-shrink-0 text-amber-500" />
            <div>
              {<LocalizedText value={"\r\n              New profiles receive a unique monotonic wallet index during signup from the shared database sequence. This tool only verifies existing profiles for missing or invalid indexes; it never rewrites indexes or advances the sequence.\r\n            "} />}</div>
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isProcessing && (
            <div className="space-y-4">
              <Progress value={progress} />
              <div className="w-full h-64 bg-muted rounded-md p-4 overflow-y-auto">
                <pre className="text-xs font-mono">
                  {logs.map((log, i) => (
                    <div key={i}>{log}</div>
                  ))}
                </pre>
              </div>
            </div>
          )}
        </CardContent>
        <CardFooter>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button disabled={isProcessing}>
                {isProcessing ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <DatabaseZap className="mr-2 h-4 w-4" />
                )}
                {<LocalizedText value={"\r\n                Verify Wallet Indexes\r\n              "} />}</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{<LocalizedText value={"Are you sure?"} />}</AlertDialogTitle>
                <AlertDialogDescription>
                  {<LocalizedText value={"\r\n                  This checks for missing or invalid wallet indexes. It does not change profile rows or advance the sequence. Any legacy gaps are blocked for a reviewed database repair.\r\n                "} />}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{<LocalizedText value={"Cancel"} />}</AlertDialogCancel>
                <AlertDialogAction onClick={handleAssignSet}>{<LocalizedText value={"Run Integrity Check"} />}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </CardFooter>
      </Card>
    </div>
  );
}