"use client";

import * as React from "react";
import { useDisplaySettings } from "@/hooks/useSettings";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { UsersIcon, EyeIcon, EyeOffIcon, RefreshCwIcon } from "lucide-react";

const DEFAULT_TEXT = "Sohbet ve ilan odası";
const MAX_LEN = 40;

/**
 * Uygulamada odaların altındaki çevrim içi göstergesi.
 * - Açık: kişi sayısı görünür; odada 0 kişi varsa sayı yerine aşağıdaki metin yazar.
 * - Kapalı: tüm odalarda sayı yerine aşağıdaki metin yazar.
 */
export function OnlineDisplayCard() {
  const { display, isLoading, isError, updateDisplay, isUpdating } = useDisplaySettings();

  const [showOnline, setShowOnline] = React.useState<boolean>(true);
  const [text, setText] = React.useState<string>("");

  React.useEffect(() => {
    if (display) {
      setShowOnline(display.show_online_count);
      setText(display.online_hidden_text);
    }
  }, [display]);

  const savedText = display?.online_hidden_text ?? "";
  const textChanged = text.trim() !== savedText.trim();
  const previewText = text.trim() || DEFAULT_TEXT;

  const handleToggle = (checked: boolean) => {
    setShowOnline(checked);
    // Kayıt başarısız olursa anahtarı eski konumuna döndür (veritabanıyla tutarlı kalsın)
    updateDisplay({ show_online_count: checked }, { onError: () => setShowOnline(!checked) });
  };

  const handleSaveText = () => {
    updateDisplay({ online_hidden_text: text.trim().slice(0, MAX_LEN) });
  };

  if (isLoading) {
    return (
      <Card className="border">
        <CardContent className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
          <RefreshCwIcon className="size-4 animate-spin" /> Çevrim içi ayarı yükleniyor...
        </CardContent>
      </Card>
    );
  }

  if (isError) {
    return (
      <Card className="border border-destructive/30">
        <CardContent className="py-6 text-sm text-destructive">
          Çevrim içi ayarı okunamadı. Sayfayı yenileyin; sorun sürerse geliştiriciye haber verin.
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="border transition-all duration-200">
      <CardHeader className="flex flex-row items-start justify-between space-y-0 pb-4">
        <div className="space-y-1 pr-4">
          <CardTitle className="text-lg flex items-center gap-2">
            <UsersIcon className="size-5 text-primary" />
            Çevrim İçi Göstergesi
          </CardTitle>
          <CardDescription className="text-sm">
            Odaların altında kaç kişinin çevrim içi olduğunu gösterin veya gizleyin. Değişiklik uygulamada en geç 1 dakika içinde geçerli olur.
          </CardDescription>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Switch
            id="online-count-switch"
            checked={showOnline}
            onCheckedChange={handleToggle}
            disabled={isUpdating}
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Durum:</span>
          {showOnline ? (
            <Badge className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5 px-2.5 py-1">
              <EyeIcon className="size-3.5" /> Açık: kişi sayısı görünüyor
            </Badge>
          ) : (
            <Badge variant="outline" className="gap-1.5 px-2.5 py-1">
              <EyeOffIcon className="size-3.5" /> Kapalı: sayı gizli
            </Badge>
          )}
        </div>

        <div className="space-y-2">
          <label htmlFor="online-hidden-text" className="text-sm font-medium">
            Sayı yerine yazacak metin
          </label>
          <div className="flex gap-2">
            <Input
              id="online-hidden-text"
              value={text}
              maxLength={MAX_LEN}
              placeholder={DEFAULT_TEXT}
              onChange={(e) => setText(e.target.value)}
              disabled={isUpdating}
            />
            <Button onClick={handleSaveText} disabled={isUpdating || !textChanged} className="shrink-0">
              Kaydet
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Boş bırakılırsa &quot;{DEFAULT_TEXT}&quot; yazar. En fazla {MAX_LEN} karakter.
          </p>
        </div>

        <div className="p-4 rounded-xl border bg-muted/50 text-sm text-muted-foreground space-y-1.5">
          <p className="font-medium text-foreground">Uygulamada nasıl görünür?</p>
          {showOnline ? (
            <>
              <p>Odada kimse yokken: <strong className="text-foreground">{previewText}</strong></p>
              <p>1 kişi ve üstü: <strong className="text-foreground">● 12 kişi çevrim içi</strong></p>
            </>
          ) : (
            <p>Tüm odalarda: <strong className="text-foreground">{previewText}</strong></p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
