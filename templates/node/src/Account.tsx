import { BookOpen, LogOut } from 'lucide-react';
import { Avatar, Badge, Button, Card, CardContent, CardHeader, PageHeader } from './components/ui';
import type { User } from './lib/api';

/* The signed-in person's account: who they are, their role, and signing out. */
export default function Account({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  return (
    <>
      <PageHeader title="Account" description="Your profile and access in this app." />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Profile" />
          <CardContent className="flex items-center gap-4">
            <Avatar name={user.name || user.email} size="lg" />
            <div className="min-w-0">
              <p className="truncate font-medium text-foreground">{user.name || user.email.split('@')[0]}</p>
              <p className="truncate text-sm text-muted">{user.email}</p>
            </div>
            <Badge tone={user.role === 'admin' ? 'primary' : 'neutral'} className="ml-auto capitalize">
              {user.role}
            </Badge>
          </CardContent>
        </Card>
        <Card>
          <CardHeader title="More" />
          <CardContent className="space-y-2">
            <a
              href="/docs"
              className="flex items-center gap-2.5 rounded-lg px-2 py-2 text-sm text-foreground transition hover:bg-surface-muted"
            >
              <BookOpen className="h-4 w-4 text-muted" aria-hidden="true" />
              API reference
            </a>
            <Button variant="secondary" icon={<LogOut className="h-4 w-4" />} onClick={onSignOut} className="w-full">
              Sign out
            </Button>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
