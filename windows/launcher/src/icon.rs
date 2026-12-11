//! The icons build.rs makes from `windows/icon/*.svg` (no binary is committed).
//! Off Windows nothing embeds them; the tests read the generated files.

#[cfg(test)]
mod tests {
    const APP_ICO: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/app.ico"));
    const FILE_ICO: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/file.ico"));
    /// Windows asks for 16, 24, 32, 48 and 256 at the least.
    const SIZES: [u32; 8] = [16, 20, 24, 32, 40, 48, 64, 256];

    fn images(bytes: &[u8]) -> Vec<ico::IconImage> {
        let dir = ico::IconDir::read(std::io::Cursor::new(bytes)).unwrap();
        assert_eq!(dir.resource_type(), ico::ResourceType::Icon);
        dir.entries().iter().map(|e| e.decode().unwrap()).collect()
    }

    fn pixel(img: &ico::IconImage, x: u32, y: u32) -> [u8; 4] {
        let i = ((y * img.width() + x) * 4) as usize;
        img.rgba_data()[i..i + 4].try_into().unwrap()
    }

    fn assert_blue([r, g, b, a]: [u8; 4], what: &str) {
        assert!(a == 255 && b > 150 && b as i32 - r as i32 > 80 && b > g, "{what}: rgba({r},{g},{b},{a}) is not blue");
    }

    #[test]
    fn every_size_in_both_icons() {
        for (name, bytes) in [("app", APP_ICO), ("file", FILE_ICO)] {
            let imgs = images(bytes);
            let got: Vec<(u32, u32)> = imgs.iter().map(|i| (i.width(), i.height())).collect();
            let want: Vec<(u32, u32)> = SIZES.iter().map(|&s| (s, s)).collect();
            assert_eq!(got, want, "{name}.ico");
        }
    }

    #[test]
    fn no_size_is_blank() {
        for (name, bytes) in [("app", APP_ICO), ("file", FILE_ICO)] {
            for img in images(bytes) {
                let opaque = img.rgba_data().chunks(4).filter(|p| p[3] > 0).count();
                let total = (img.width() * img.height()) as usize;
                // A drawn icon, not a speck: at least a third of the square is painted.
                assert!(opaque * 3 > total, "{name}.ico {}px: {opaque}/{total} pixels painted", img.width());
            }
        }
    }

    #[test]
    fn app_256_is_the_m_plate_and_the_woven_hash() {
        let img = images(APP_ICO).into_iter().find(|i| i.width() == 256).unwrap();
        // 64-unit viewBox x 4. The letter plate spans x 2..34, y 17..47: (20, 128) is
        // its gradient left of the M; (48, 140) is inside the M's left stem (white).
        assert_blue(pixel(&img, 20, 128), "plate at (20,128)");
        assert_eq!(pixel(&img, 48, 140), [255, 255, 255, 255], "M stem at (48,140)");
        // The # behind it: its right vertical bar (x 47..54.5, skewX(-9) about the
        // centre, so +3.5 units at y = 10) shows above the plate at (216, 40).
        assert_blue(pixel(&img, 216, 40), "# bar at (216,40)");
        // The plate's drop shadow (feDropShadow, dy 1.6) shows just below it at
        // y = 48 units: partly transparent, so the filter rendered and is not a flood.
        let [_, _, _, a] = pixel(&img, 40, 192);
        assert!(a > 0 && a < 255, "shadow at (40,192): alpha {a}");
        // Top-left corner: transparent.
        assert_eq!(pixel(&img, 4, 4)[3], 0, "corner at (4,4)");
    }

    #[test]
    fn file_256_is_a_page_with_the_m_plate() {
        let img = images(FILE_ICO).into_iter().find(|i| i.width() == 256).unwrap();
        // The page (#f7f8fa, x 14.5..56.2, y 4.5..59.5) below its text lines.
        assert_eq!(pixel(&img, 180, 208), [247, 248, 250, 255], "page at (180,208)");
        // A text line (#2f80d8, x 38..52, y 27..29.6) and the M plate on the left edge.
        assert_blue(pixel(&img, 180, 113), "text line at (180,113)");
        assert_blue(pixel(&img, 40, 120), "plate at (40,120)");
        // Outside the page: transparent.
        assert_eq!(pixel(&img, 4, 4)[3], 0, "corner at (4,4)");
    }
}
