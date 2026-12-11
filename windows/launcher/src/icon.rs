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
    fn app_256_is_blue_near_the_centre() {
        let img = images(APP_ICO).into_iter().find(|i| i.width() == 256).unwrap();
        // 64-unit viewBox x 4. (128, 134) is the second text line on the white page
        // (#2457d6); (32, 128) the rounded plate's gradient left of the pages.
        assert_blue(pixel(&img, 128, 134), "text line at (128,134)");
        assert_blue(pixel(&img, 32, 128), "plate at (32,128)");
        // And the page itself is white, so the blue is the design, not a flood fill.
        assert_eq!(pixel(&img, 100, 210), [255, 255, 255, 255], "page at (100,210)");
    }

    #[test]
    fn file_256_is_a_page_with_the_app_badge() {
        let img = images(FILE_ICO).into_iter().find(|i| i.width() == 256).unwrap();
        // The folded page (white) top right of centre, the badge's plate bottom left.
        assert_eq!(pixel(&img, 180, 150), [255, 255, 255, 255], "page at (180,150)");
        assert_blue(pixel(&img, 48, 200), "badge at (48,200)");
        // Outside the page: transparent.
        assert_eq!(pixel(&img, 4, 4)[3], 0, "corner at (4,4)");
    }
}
