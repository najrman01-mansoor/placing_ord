import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { collection, doc, getDoc, getDocs, setDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db, googleProvider, BOOTSTRAPPED_ADMIN_EMAIL } from './lib/firebase';
import {
  DEFAULT_SYSTEM_SETTINGS,
  type CampaignRecord,
  type ClientDocumentRecord,
  type HolidayRecord,
  type HospitalRecord,
  type NavTab,
  type NonFdgProductionRecord,
  type ProductRecord,
  type ServerConfigStatus,
  type SystemSettingsRecord,
  type UnitRecord,
  type UserProfile,
} from './lib/types';
import { ensureInitialMasterData, fetchServerConfigStatus } from './lib/services';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginView } from './components/LoginView';
import { PendingAuthView } from './components/PendingAuthView';
import { AppShell } from './components/AppShell';
import { DashboardView } from './components/DashboardView';
import { PlaceOrderView } from './components/PlaceOrderView';
import { OrderHistoryView } from './components/OrderHistoryView';
import { NonFdgProductionView } from './components/NonFdgProductionView';
import { HolidaysView } from './components/HolidaysView';
import { ProfileView } from './components/ProfileView';
import { AdminPanel } from './components/admin/AdminPanel';

function ShreejiApp() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState('');

  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const [hospitals, setHospitals] = useState<HospitalRecord[]>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [units, setUnits] = useState<UnitRecord[]>([]);
  const [holidays, setHolidays] = useState<HolidayRecord[]>([]);
  const [nonFdgEntries, setNonFdgEntries] = useState<NonFdgProductionRecord[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignRecord[]>([]);
  const [clientDocs, setClientDocs] = useState<ClientDocumentRecord[]>([]);
  const [settings, setSettings] = useState<SystemSettingsRecord>(DEFAULT_SYSTEM_SETTINGS);
  const [serverStatus, setServerStatus] = useState<ServerConfigStatus | null>(null);

  const loadMasterData = useCallback(async () => {
    try {
      const [hSnap, pSnap, uSnap, sSnap, holSnap, nfpSnap, cmpSnap, docSnap] = await Promise.all([
        getDocs(collection(db, 'hospitals')),
        getDocs(collection(db, 'products')),
        getDocs(collection(db, 'units')),
        getDoc(doc(db, 'systemSettings', 'global')),
        getDocs(collection(db, 'holidays')).catch(() => null),
        getDocs(collection(db, 'nonFdgProduction')).catch(() => null),
        getDocs(collection(db, 'campaigns')).catch(() => null),
        getDocs(collection(db, 'clientDocuments')).catch(() => null),
      ]);
      setHospitals(hSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<HospitalRecord, 'id'>) })));
      setProducts(
        pSnap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<ProductRecord, 'id'>) }))
          .sort((a, b) => a.displayOrder - b.displayOrder)
      );
      setUnits(
        uSnap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<UnitRecord, 'id'>) }))
          .sort((a, b) => a.displayOrder - b.displayOrder)
      );
      if (holSnap) {
        setHolidays(
          holSnap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<HolidayRecord, 'id'>) }))
            .sort((a, b) => a.date.localeCompare(b.date))
        );
      }
      if (nfpSnap) {
        setNonFdgEntries(
          nfpSnap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<NonFdgProductionRecord, 'id'>) }))
            .sort((a, b) => a.date.localeCompare(b.date))
        );
      }
      if (cmpSnap) {
        setCampaigns(
          cmpSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CampaignRecord, 'id'>) }))
        );
      }
      if (docSnap) {
        setClientDocs(
          docSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ClientDocumentRecord, 'id'>) }))
        );
      }
      if (sSnap.exists()) {
        setSettings({ ...DEFAULT_SYSTEM_SETTINGS, ...(sSnap.data() as Partial<SystemSettingsRecord>) });
      }
    } catch (err) {
      console.error('Error loading master data:', err);
    }
  }, []);

  // Load server time & integration availability
  useEffect(() => {
    void fetchServerConfigStatus().then((st) => {
      if (st) setServerStatus(st);
    });
  }, []);

  // Subscribe to Firebase Auth state
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      setAuthError('');
      if (!fbUser) {
        setProfile(null);
        setAuthReady(true);
        return;
      }

      setProfileLoading(true);
      try {
        const userRef = doc(db, 'users', fbUser.uid);
        const snap = await getDoc(userRef);

        if (snap.exists()) {
          const existing = snap.data() as UserProfile;
          setProfile(existing);
          if (existing.status === 'Approved') {
            if (existing.role === 'Admin') {
              await ensureInitialMasterData(existing.uid, existing.fullName);
            }
            await loadMasterData();
          }
        } else if (
          fbUser.emailVerified &&
          fbUser.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
        ) {
          // Auto-provision the bootstrapped administrator account
          const adminProfile: UserProfile = {
            uid: fbUser.uid,
            fullName: fbUser.displayName || 'SHREEJI Administrator',
            mobile: '9999999999',
            email: fbUser.email || '',
            designation: 'Administrator',
            organization: 'Shreeji Imaging and Diagnostics Centre Pvt. Ltd.',
            hospitalIds: [],
            hospitalNames: [],
            status: 'Approved',
            role: 'Admin',
          };
          await setDoc(userRef, {
            ...adminProfile,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          setProfile(adminProfile);
          await ensureInitialMasterData(adminProfile.uid, adminProfile.fullName);
          await loadMasterData();
        } else {
          setProfile(null);
        }
      } catch (err) {
        console.error('Auth profile load error:', err);
        setAuthError('Could not load your authorization profile. Please sign in again.');
      } finally {
        setProfileLoading(false);
        setAuthReady(true);
      }
    });
    return () => unsub();
  }, [loadMasterData]);

  async function handleGoogleSignIn() {
    setSigningIn(true);
    setAuthError('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in failed.';
      if (msg.includes('auth/unauthorized-domain')) {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'your live domain';
        setAuthError(
          `This domain (${host}) is not authorized in Firebase Authentication yet. Add "${host}" in Firebase Console → Authentication → Settings → Authorized domains, then refresh and try again.`
        );
      } else if (msg.includes('auth/popup-blocked')) {
        setAuthError('Google Sign-In popup was blocked by your browser. Please allow popups for this site and try again.');
      } else if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  }

  async function handleSignOut() {
    await signOut(auth);
    setProfile(null);
    setActiveTab('dashboard');
  }

  if (!authReady || profileLoading) {
    return (
      <div className="min-h-screen bg-[#F7F8FA] flex items-center justify-center p-6">
        <div className="text-center">
          <div className="w-11 h-11 mx-auto rounded-lg bg-[#D71920] text-white flex items-center justify-center font-extrabold text-xl mb-3">
            S
          </div>
          <div className="text-sm font-semibold text-[#202124]">SHREEJI</div>
          <div className="text-xs text-[#5F6368] mt-1">Verifying authorization...</div>
        </div>
      </div>
    );
  }

  if (!firebaseUser) {
    return <LoginView onGoogleSignIn={handleGoogleSignIn} signingIn={signingIn} authError={authError} />;
  }

  if (!profile || profile.status !== 'Approved') {
    return (
      <PendingAuthView
        firebaseUid={firebaseUser.uid}
        firebaseEmail={firebaseUser.email || ''}
        firebaseDisplayName={firebaseUser.displayName || ''}
        existingProfile={profile}
        onProfileSubmitted={(newProfile) => setProfile(newProfile)}
        onSignOut={() => void handleSignOut()}
      />
    );
  }

  const serverTimeLabel = serverStatus?.serverTime?.timeStr || '';

  return (
    <AppShell
      user={profile}
      timezone={settings.timezone}
      activeTab={activeTab}
      onSelectTab={(tab) => {
        if (tab === 'admin' && profile.role !== 'Admin') return;
        setActiveTab(tab);
      }}
      onSignOut={() => void handleSignOut()}
      serverTimeLabel={serverTimeLabel}
      campaigns={campaigns}
      documents={clientDocs}
    >
      {activeTab === 'dashboard' && (
        <DashboardView
          user={profile}
          hospitals={hospitals}
          products={products}
          settings={settings}
          refreshTrigger={refreshTrigger}
          onGoToPlaceOrder={() => setActiveTab('place-order')}
        />
      )}

      {activeTab === 'place-order' && (
        <PlaceOrderView
          user={profile}
          hospitals={hospitals}
          products={products}
          units={units}
          holidays={holidays}
          settings={settings}
          onOrderSubmitted={() => setRefreshTrigger((n) => n + 1)}
          onGoToHistory={() => setActiveTab('history')}
        />
      )}

      {activeTab === 'history' && (
        <OrderHistoryView
          user={profile}
          hospitals={hospitals}
          products={products}
          units={units}
          settings={settings}
          refreshTrigger={refreshTrigger}
        />
      )}

      {activeTab === 'non-fdg-production' && (
        <NonFdgProductionView entries={nonFdgEntries} timezone={settings.timezone} />
      )}

      {activeTab === 'holidays' && (
        <HolidaysView holidays={holidays} timezone={settings.timezone} />
      )}

      {activeTab === 'profile' && (
        <ProfileView
          user={profile}
          timezone={settings.timezone}
          onProfileUpdated={(updated) => setProfile(updated)}
        />
      )}

      {activeTab === 'admin' && profile.role === 'Admin' && (
        <AdminPanel
          admin={profile}
          hospitals={hospitals}
          products={products}
          units={units}
          holidays={holidays}
          nonFdgEntries={nonFdgEntries}
          campaigns={campaigns}
          documents={clientDocs}
          settings={settings}
          serverStatus={serverStatus}
          onMastersChanged={loadMasterData}
        />
      )}
    </AppShell>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ShreejiApp />
    </ErrorBoundary>
  );
}
