"use client";
import { useAppLanguage } from '@/context/i18n-context';

import React from "react";
import { useUserProfile } from "@/lib/hooks/useUserProfile";
import { Skeleton } from "@/components/ui/skeleton";
import { LocalizedText } from '@/components/i18n/localized-text';

export function UserProfileCard({ userId }: { userId: string }) {
  const appLocaleForFormatting = useAppLanguage();
  const { profile, loading } = useUserProfile(userId);

  if (loading) {
    return (
      <div className="space-y-4 border border-border p-6 rounded-xl bg-card">
        <Skeleton className="h-6 w-1/3 mb-2" />
        <Skeleton className="h-4 w-1/4" />
        <div className="grid grid-cols-2 gap-4 pt-4 border-t border-border">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-4 border border-border p-6 rounded-xl bg-card text-card-foreground transition-all duration-200 motion-safe:hover:-translate-y-0.5 motion-safe:hover:shadow-md">
      <div className="min-w-0">
        <h3 className="min-w-0 max-w-full truncate whitespace-nowrap text-base sm:text-lg font-bold" title={`@${profile?.username || "trader"}`}>@{profile?.username || "trader"}</h3>
        <p className="text-sm text-muted-foreground">{<LocalizedText value="Member Since" after=" " />}{profile?.created_at ? new Date(profile.created_at).toLocaleDateString(appLocaleForFormatting) : "N/A"}</p>
      </div>

      <div className="grid min-w-0 grid-cols-2 gap-4 pt-4 border-t border-border">
        <div className="min-w-0">
          <span className="text-xs text-muted-foreground">{<LocalizedText value={"Username"} />}</span>
          <p className="min-w-0 max-w-full truncate whitespace-nowrap font-medium" title={`@${profile?.username || "trader"}`}>@{profile?.username || "trader"}</p>
        </div>
        <div className="min-w-0">
          <span className="text-xs text-muted-foreground">{<LocalizedText value={"Country"} />}</span>
          <p className="min-w-0 truncate font-medium">{profile?.country || "Global"}</p>
        </div>
        <div>
          <span className="text-xs text-muted-foreground">{<LocalizedText value={"Member Since"} />}</span>
          <p className="font-medium">
            {profile?.created_at ? new Date(profile.created_at).toLocaleDateString(appLocaleForFormatting) : "N/A"}
          </p>
        </div>
        <div>
          <span className="text-xs text-muted-foreground">{<LocalizedText value={"Preferred Currency"} />}</span>
          <p className="font-medium">{profile?.preferred_currency || "USD"}</p>
        </div>
      </div>
    </div>
  );
}

export default UserProfileCard;
