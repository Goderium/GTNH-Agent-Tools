import java.awt.Color;
import java.awt.Font;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.file.Path;
import java.util.Locale;

import javax.imageio.ImageIO;

/** A compact proof sheet. Individual PNGs always keep the requested resolution. */
final class Comparison {
    private static final int GAP = 12, TITLE = 38;
    private final int width, height, columns;
    private final BufferedImage sheet;

    Comparison(int w, int h, int count) {
        columns = count <= 3 ? count : count == 4 ? 2 : count <= 9 ? 3 : 4;
        int rows = (count + columns - 1) / columns;
        double scale = Math.min(1, 960.0 / Math.max(w, h));
        width = Math.max(2, (int) (w * scale) & ~1);
        height = Math.max(2, (int) (h * scale) & ~1);
        sheet = new BufferedImage(columns * (width + GAP) + GAP, rows * (height + TITLE) + GAP,
            BufferedImage.TYPE_INT_RGB);
        var g = sheet.createGraphics();
        g.setColor(new Color(0x111920));
        g.fillRect(0, 0, sheet.getWidth(), sheet.getHeight());
        g.dispose();
    }

    void add(int index, String name, BufferedImage image, Preview.Frame f) {
        int x = GAP + index % columns * (width + GAP), y = index / columns * (height + TITLE);
        var g = sheet.createGraphics();
        try {
            g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON);
            g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            g.drawImage(image, x, y + TITLE, width, height, null);
            g.clipRect(x, y, width, TITLE);
            g.setColor(new Color(0x111920));
            g.fillRect(x, y, width, TITLE);
            g.setFont(new Font(Font.SANS_SERIF, Font.BOLD, 15));
            g.setColor(new Color(0xe8f2fa));
            g.drawString(name, x, y + 25);
            int used = g.getFontMetrics().stringWidth(name) + 14;
            String time = String.format(Locale.ROOT, "t %.3f s   /   phase %.3f", f.seconds(), f.phase());
            g.setFont(new Font(Font.MONOSPACED, Font.PLAIN, 12));
            int offset = width - g.getFontMetrics().stringWidth(time);
            g.setColor(new Color(0x99bdcf));
            if (offset > used) g.drawString(time, x + offset, y + 25);
        } finally {
            g.dispose();
        }
    }

    void save(String name) throws IOException {
        ImageIO.write(sheet, "png", Path.of("output", name + ".png").toFile());
    }
}
