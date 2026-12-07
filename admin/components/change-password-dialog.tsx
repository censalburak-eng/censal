"use client"

import React, { useState } from "react"
import { toast } from "sonner"
import { KeyRound, Loader2, ShieldAlert } from "lucide-react"
import { createClient } from "@/lib/client"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"

const MIN_LENGTH = 8

// Giriş yapmış yöneticinin kendi şifresini değiştirmesi.
// Şifre Supabase Auth'ta (auth.users, hash'li) tutulur; tablo/SQL değişikliği gerekmez.
// Önce mevcut şifre doğrulanır, sonra updateUser ile yeni şifre yazılır.
export function ChangePasswordDialog() {
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const [confirm, setConfirm] = useState("")
  const [isLoading, setIsLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const reset = () => {
    setCurrent("")
    setNext("")
    setConfirm("")
    setErrorMessage(null)
    setIsLoading(false)
  }

  const handleOpenChange = (value: boolean) => {
    if (isLoading) return
    setOpen(value)
    if (!value) reset()
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMessage(null)

    if (next.length < MIN_LENGTH) {
      setErrorMessage(`Yeni şifre en az ${MIN_LENGTH} karakter olmalı.`)
      return
    }
    if (next !== confirm) {
      setErrorMessage("Yeni şifreler birbiriyle aynı değil.")
      return
    }
    if (next === current) {
      setErrorMessage("Yeni şifre mevcut şifreyle aynı olamaz.")
      return
    }

    setIsLoading(true)
    try {
      const supabase = createClient()

      const { data: { user } } = await supabase.auth.getUser()
      if (!user?.email) {
        setErrorMessage("Oturum doğrulanamadı. Lütfen çıkış yapıp tekrar giriş yapın.")
        setIsLoading(false)
        return
      }

      // 1. Mevcut şifreyi doğrula
      const { error: verifyError } = await supabase.auth.signInWithPassword({
        email: user.email,
        password: current,
      })
      if (verifyError) {
        setErrorMessage(
          verifyError.message.includes("Invalid login credentials")
            ? "Mevcut şifre hatalı."
            : verifyError.message
        )
        setIsLoading(false)
        return
      }

      // 2. Yeni şifreyi kaydet
      const { error: updateError } = await supabase.auth.updateUser({ password: next })
      if (updateError) {
        const msg = updateError.message.toLowerCase()
        setErrorMessage(
          msg.includes("different from the old")
            ? "Yeni şifre eski şifreyle aynı olamaz."
            : msg.includes("weak") || msg.includes("should be at least") || msg.includes("characters")
              ? "Şifre çok zayıf. Daha uzun ve harf, rakam karışık bir şifre deneyin."
              : updateError.message
        )
        setIsLoading(false)
        return
      }

      // 3. Diğer cihazlardaki açık oturumları kapat (bu oturum açık kalır)
      await supabase.auth.signOut({ scope: "others" }).catch(() => {})

      toast.success("Şifreniz değiştirildi. Diğer cihazlardaki oturumlar kapatıldı.")
      setOpen(false)
      reset()
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Şifre değiştirilirken beklenmeyen bir hata oluştu."
      )
      setIsLoading(false)
    }
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setOpen(true)}
        className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1.5"
      >
        <KeyRound className="h-3.5 w-3.5" />
        Şifre Değiştir
      </Button>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="sm:max-w-md">
          <form onSubmit={handleSubmit} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Şifre Değiştir</DialogTitle>
              <DialogDescription>
                Güvenlik için önce mevcut şifrenizi girin.
              </DialogDescription>
            </DialogHeader>

            <FieldGroup>
              {errorMessage && (
                <div className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                  <ShieldAlert className="h-5 w-5 shrink-0 mt-0.5" />
                  <p className="leading-tight font-medium">{errorMessage}</p>
                </div>
              )}

              <Field>
                <FieldLabel htmlFor="current-password">Mevcut Şifre</FieldLabel>
                <Input
                  id="current-password"
                  type="password"
                  value={current}
                  onChange={(e) => setCurrent(e.target.value)}
                  required
                  autoComplete="current-password"
                  disabled={isLoading}
                />
              </Field>

              <Field>
                <FieldLabel htmlFor="new-password">Yeni Şifre</FieldLabel>
                <Input
                  id="new-password"
                  type="password"
                  value={next}
                  onChange={(e) => setNext(e.target.value)}
                  required
                  minLength={MIN_LENGTH}
                  autoComplete="new-password"
                  disabled={isLoading}
                />
                <FieldDescription className="text-xs">
                  En az {MIN_LENGTH} karakter.
                </FieldDescription>
              </Field>

              <Field>
                <FieldLabel htmlFor="confirm-password">Yeni Şifre (Tekrar)</FieldLabel>
                <Input
                  id="confirm-password"
                  type="password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  required
                  autoComplete="new-password"
                  disabled={isLoading}
                />
              </Field>
            </FieldGroup>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleOpenChange(false)}
                disabled={isLoading}
              >
                Vazgeç
              </Button>
              <Button type="submit" disabled={isLoading}>
                {isLoading ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Kaydediliyor...
                  </>
                ) : (
                  "Şifreyi Değiştir"
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
