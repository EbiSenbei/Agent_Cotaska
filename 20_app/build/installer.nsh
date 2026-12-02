!macro customInit
  ; 旧インストール先と二重フォルダをCotaska直下へ補正する。
  StrCmp $INSTDIR "$PROGRAMFILES64\Cotaska\CotaskaCore" 0 +2
    StrCpy $INSTDIR "$PROGRAMFILES64\Cotaska"
  StrCmp $INSTDIR "$PROGRAMFILES\Cotaska\CotaskaCore" 0 +2
    StrCpy $INSTDIR "$PROGRAMFILES\Cotaska"
  StrCmp $INSTDIR "$PROGRAMFILES64\Cotaska\Cotaska" 0 +2
    StrCpy $INSTDIR "$PROGRAMFILES64\Cotaska"
  StrCmp $INSTDIR "$PROGRAMFILES\Cotaska\Cotaska" 0 +2
    StrCpy $INSTDIR "$PROGRAMFILES\Cotaska"
!macroend
