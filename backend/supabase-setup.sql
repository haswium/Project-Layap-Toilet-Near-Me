-- TOILET NEAR ME - FINAL DATABASE SETUP 

-- 1. TABLES & INDEXES
CREATE TABLE IF NOT EXISTS profiles (
  id UUID REFERENCES auth.users(id) PRIMARY KEY,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS toilets (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  name TEXT NOT NULL,
  latitude DECIMAL(10, 8) NOT NULL,
  longitude DECIMAL(11, 8) NOT NULL,
  address TEXT NOT NULL,
  floor TEXT,
  price_type TEXT NOT NULL CHECK (price_type IN ('gratis', 'berbayar')),
  price INTEGER DEFAULT 0,
  comfort INTEGER NOT NULL CHECK (comfort >= 1 AND comfort <= 5),
  description TEXT,
  facilities JSONB DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS toilet_images (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  toilet_id UUID REFERENCES toilets(id) ON DELETE CASCADE NOT NULL,
  image_url TEXT NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reports (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE NOT NULL,
  name TEXT NOT NULL,
  latitude DECIMAL(10, 8) NOT NULL,
  longitude DECIMAL(11, 8) NOT NULL,
  address TEXT NOT NULL,
  floor TEXT,
  price_type TEXT NOT NULL CHECK (price_type IN ('gratis', 'berbayar')),
  price INTEGER DEFAULT 0,
  comfort INTEGER NOT NULL CHECK (comfort >= 1 AND comfort <= 5),
  description TEXT,
  facilities JSONB DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  reviewed_by UUID REFERENCES profiles(id)
);

CREATE TABLE IF NOT EXISTS report_images (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  report_id UUID REFERENCES reports(id) ON DELETE CASCADE NOT NULL,
  image_url TEXT NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_toilets_status ON toilets(status);
CREATE INDEX IF NOT EXISTS idx_toilets_location ON toilets(latitude, longitude);
CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status);
CREATE INDEX IF NOT EXISTS idx_reports_user_id ON reports(user_id);
CREATE INDEX IF NOT EXISTS idx_toilet_images_toilet_id ON toilet_images(toilet_id);
CREATE INDEX IF NOT EXISTS idx_report_images_report_id ON report_images(report_id);

-- 2. ENABLE RLS
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE toilets ENABLE ROW LEVEL SECURITY;
ALTER TABLE toilet_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_images ENABLE ROW LEVEL SECURITY;

-- 3. TRIGGER AUTO-CREATE PROFILE (SUDAH DIPERBAIKI: ON CONFLICT DO NOTHING)
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, email, role)
  VALUES (new.id, new.email, 'user')
  ON CONFLICT (id) DO NOTHING; 
  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 4. RLS POLICIES
-- Hapus semua policy lama (termasuk yang dobel)
DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT schemaname, tablename, policyname FROM pg_policies
    WHERE (schemaname = 'public' AND tablename IN ('profiles','toilets','toilet_images','reports','report_images'))
       OR (schemaname = 'storage' AND tablename = 'objects'
           AND policyname IN ('Public Access - Photos','User Delete Own - Photos','Authenticated Upload - Photos'))
  LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = public STABLE AS
$$ SELECT EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin') $$;

-- Profiles: dibuat oleh trigger, user tidak bisa insert/update
CREATE POLICY "profiles_select" ON profiles FOR SELECT TO authenticated
  USING (auth.uid() = id OR public.is_admin());

-- Toilets
CREATE POLICY "toilets_select" ON toilets FOR SELECT USING (status = 'approved');
CREATE POLICY "toilets_all_admin" ON toilets FOR ALL TO authenticated
  USING (public.is_admin());

-- Toilet Images
CREATE POLICY "toilet_images_select" ON toilet_images FOR SELECT USING (
  EXISTS (SELECT 1 FROM toilets t WHERE t.id = toilet_id AND t.status = 'approved'));
CREATE POLICY "toilet_images_all_admin" ON toilet_images FOR ALL TO authenticated
  USING (public.is_admin());

-- Reports
CREATE POLICY "reports_select" ON reports FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());
CREATE POLICY "reports_insert" ON reports FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id AND status = 'pending');
CREATE POLICY "reports_update" ON reports FOR UPDATE TO authenticated
  USING ((auth.uid() = user_id AND status = 'pending') OR public.is_admin());
CREATE POLICY "reports_delete" ON reports FOR DELETE TO authenticated
  USING (auth.uid() = user_id AND status IN ('pending', 'rejected'));

-- Report Images
CREATE POLICY "report_images_select" ON report_images FOR SELECT TO authenticated USING (
  EXISTS (SELECT 1 FROM reports r WHERE r.id = report_id
          AND (r.user_id = auth.uid() OR public.is_admin())));
CREATE POLICY "report_images_insert" ON report_images FOR INSERT TO authenticated WITH CHECK (
  EXISTS (SELECT 1 FROM reports r WHERE r.id = report_id
          AND r.user_id = auth.uid() AND r.status = 'pending'));
CREATE POLICY "report_images_delete" ON report_images FOR DELETE TO authenticated USING (
  EXISTS (SELECT 1 FROM reports r WHERE r.id = report_id
          AND r.user_id = auth.uid() AND r.status = 'pending'));

-- 5. STORAGE
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('toilet-photos', 'toilet-photos', true, 3145728, ARRAY['image/*'])
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "Public Access - Photos" ON storage.objects FOR SELECT
  USING (bucket_id = 'toilet-photos');
CREATE POLICY "Authenticated Upload - Photos" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'toilet-photos');
CREATE POLICY "User Delete Own - Photos" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'toilet-photos' AND auth.uid()::text = owner_id);

-- 6. TRIGGER updated_at
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS update_toilets_updated_at ON toilets;
CREATE TRIGGER update_toilets_updated_at BEFORE UPDATE ON toilets
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 7. DATA CONTOH (aman dijalankan ulang)
INSERT INTO toilets (name, latitude, longitude, address, floor, price_type, price, comfort, description, facilities, status)
SELECT * FROM (VALUES
('Toilet Masjid Manarul Ilmi ITS', -7.2809, 112.7937, 'Kampus ITS Sukolilo, Keputih, Kec. Sukolilo, Surabaya', 'Lantai Dasar', 'gratis', 0, 4, 'Toilet dan tempat wudu utama di masjid kampus ITS, buka 24 jam.', '["air", "pria", "wanita"]'::jsonb, 'approved'),
('Toilet Perpustakaan Pusat ITS', -7.2825, 112.7945, 'Gedung Perpustakaan ITS, Kampus ITS Sukolilo, Surabaya', 'Lt. 1', 'gratis', 0, 5, 'Toilet bersih dengan fasilitas difabel di gedung perpustakaan utama.', '["air", "wastafel", "pria", "wanita", "difabel"]'::jsonb, 'approved'),
('Toilet Grha Sepuluh Nopember ITS', -7.2842, 112.7954, 'Jl. Raya ITS, Kampus ITS Sukolilo, Surabaya', 'Lantai Dasar', 'gratis', 0, 4, 'Toilet umum gedung serbaguna (Grha ITS), luas dan cocok digunakan saat ada acara wisuda/event.', '["air", "wastafel", "pria", "wanita", "ruang_ganti"]'::jsonb, 'approved'),
('Toilet Kantin Pusat ITS', -7.2831, 112.7950, 'Kantin Pusat ITS, Kampus ITS Sukolilo, Surabaya', NULL, 'gratis', 0, 3, 'Toilet standar di area food court / kantin pusat mahasiswa.', '["air", "wastafel", "pria", "wanita"]'::jsonb, 'approved')
) AS v(name, latitude, longitude, address, floor, price_type, price, comfort, description, facilities, status)
WHERE NOT EXISTS (SELECT 1 FROM toilets t WHERE t.name = v.name);

INSERT INTO toilet_images (toilet_id, image_url, is_primary)
SELECT t.id, data.image_url, true
FROM toilets t
JOIN (
    VALUES
        ('Toilet Masjid Manarul Ilmi ITS', 'https://www.its.ac.id/masjid-manarul-ilmi/wp-content/uploads/sites/119/2023/06/manarul-1.jpg'),
        ('Toilet Perpustakaan Pusat ITS', 'https://www.its.ac.id/perpustakaan/wp-content/uploads/sites/94/2019/04/DSC0220.jpg'),
        ('Toilet Grha Sepuluh Nopember ITS', 'https://www.its.ac.id/dkpu/wp-content/uploads/sites/82/2025/07/graha-sepuluh-nopember.jpg'),
        ('Toilet Kantin Pusat ITS', 'https://www.its.ac.id/dkpu/wp-content/uploads/sites/82/2022/04/58.png') 
) AS data(name, image_url) ON t.name = data.name
WHERE NOT EXISTS (SELECT 1 FROM toilet_images i WHERE i.toilet_id = t.id);

-- 8. SETUP ADMIN
INSERT INTO public.profiles (id, email, role)
SELECT id, email, 'admin' FROM auth.users WHERE email = 'admin1@gmail.com'
ON CONFLICT (id) DO UPDATE SET role = 'admin';

-- VERIFIKASI AKHIR
SELECT email, role FROM profiles WHERE email = 'admin1@gmail.com';