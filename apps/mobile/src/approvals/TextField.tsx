// The one text field the cards use: feedback under a plan, and "Other…" under a question (DESIGN §2 inputs).
//
// It exists so the two of them cannot drift: same height, same radius, same hairline, and the type scale's own metrics rather
// than a font size written out beside a line height that does not match it.

import { StyleSheet, TextInput, type TextInputProps } from 'react-native';

import { useTheme } from '../theme/ThemeProvider';

export interface TextFieldProps extends Omit<TextInputProps, 'style'> {
  /** A multiline field grows to this; a single-line one is a control-height row. */
  minHeight?: number;
}

export function TextField({ minHeight, multiline, ...rest }: TextFieldProps) {
  const theme = useTheme();
  const type = theme.type.secondary;
  return (
    <TextInput
      multiline={multiline}
      placeholderTextColor={theme.colours.text4}
      style={[
        styles.field,
        { fontFamily: type.fontFamily, fontSize: type.fontSize, lineHeight: type.lineHeight },
        {
          minHeight: minHeight ?? 44,
          color: theme.colours.text,
          backgroundColor: theme.colours.surface2,
          borderColor: theme.colours.inputBorder,
          borderRadius: theme.radii.input,
          ...(multiline ? { textAlignVertical: 'top' as const } : {}),
        },
      ]}
      {...rest}
    />
  );
}

const styles = StyleSheet.create({
  field: { paddingHorizontal: 10, paddingVertical: 8, borderWidth: StyleSheet.hairlineWidth },
});
